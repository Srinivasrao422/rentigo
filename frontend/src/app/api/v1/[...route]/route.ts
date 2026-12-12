import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { serverStore, StoreVehicle, StoreBooking, StoreUser } from "@/lib/serverStore";
import { checkDatabaseReady, getPrismaClient } from "@/lib/prisma";
import {
  ensureDatabaseGate,
  pgGetVehicles,
  pgGetVehicleById,
  pgGetCustomerBookings,
  pgGetAgencyBookings,
  pgGetAllBookings,
  pgCreateBooking,
  pgGetSavedVehicles,
  pgSaveVehicle,
  pgUnsaveVehicle,
  pgGetNotifications,
  pgMarkNotificationRead,
  pgGetAdminAnalytics,
  pgUpdateBookingStatus,
  pgHandoverBooking,
  pgReturnBooking,
  pgCreateVehicle,
  pgUpdateVehicleStatus,
  pgApproveVehicle,
  pgCreateMaintenance,
  pgDeleteMaintenance,
  pgGetAgencyDashboard,
  pgGetAgencyVehicles,
  pgGetAgencyMaintenance,
  pgGetAdminUsers,
  pgGetAdminAgencies,
  pgGetAdminVehicles,
  pgGetAuditLogs,
  pgToggleUserStatus,
  pgToggleAgencyApproval,
  pgOverrideBooking,
  pgCreateReview,
  pgCreateAuditLog,
} from "@/lib/prismaDb";
import {
  sanitizePgUser,
  pgRegister,
  pgLogin,
  pgRefreshToken,
  pgLogout,
  pgVerifyEmail,
  pgResendVerification,
  pgForgotPassword,
  pgResetPassword,
  pgMfaSetup,
  pgMfaVerify,
  pgMfaDisable,
  pgChangePassword,
  pgGetSessions,
  pgRevokeSession,
  pgRevokeOtherSessions,
  pgDeleteAccountRequest,
  pgUpdateProfile,
  checkPgRateLimit,
  isBetaInviteOnlyEnabled,
  pgCreateBetaInvitation,
  pgListBetaInvitations,
  pgRevokeBetaInvitation,
} from "@/lib/prismaAuthDb";
import {
  generateBase32Secret,
  verifyTotpCode,
  buildOtpAuthUrl,
  generateRecoveryCodes,
  hashTokenSha256,
} from "@/lib/totp";
import {
  sendVerificationEmail,
  sendPasswordResetEmail,
  verifyResendWebhookSignature,
  processResendWebhookEvent,
  hashRecipientEmail,
} from "@/lib/emailService";
import {
  authenticateRequest,
  authenticateRequestAsync,
  requireRoles,
  requireRolesAsync,
  verifyPasswordSync,
  hashPasswordSync,
  signToken,
  verifyToken,
  checkAuthRateLimit,
  sanitizeUserPublic,
} from "@/lib/serverAuth";

function sanitizeCustomer(user: any) {
  if (!user) return null;
  return {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: user.phone || null,
    avatarUrl: user.avatarUrl || null,
  };
}

const VALID_STATUS_TRANSITIONS: Record<string, string[]> = {
  PENDING: ["APPROVED", "REJECTED", "CANCELLED"],
  APPROVED: ["ACTIVE", "CANCELLED"],
  ACTIVE: ["COMPLETED"],
  REJECTED: [],
  CANCELLED: [],
  COMPLETED: [],
};

const PENDING_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours

function expireStalePendingBookings() {
  const now = Date.now();
  for (const b of serverStore.bookings) {
    if (b.status === "PENDING") {
      const created = new Date(b.createdAt).getTime();
      if (!Number.isNaN(created) && now - created > PENDING_EXPIRY_MS) {
        b.status = "CANCELLED";
        b.cancellationReason = "Pending reservation expired automatically after 24 hours";
      }
    }
  }
}

function recordTelemetry(startMs: number, path: string, status: number, message?: string) {
  const elapsed = Math.max(1, Date.now() - startMs);
  serverStore.requestCount += 1;
  serverStore.recentLatenciesMs.push(elapsed);
  if (serverStore.recentLatenciesMs.length > 100) {
    serverStore.recentLatenciesMs.shift();
  }
  if (status >= 500) {
    serverStore.errorCount += 1;
    serverStore.recentErrors.unshift({
      timestamp: new Date().toISOString(),
      path,
      message: message || `HTTP ${status}`,
    });
    if (serverStore.recentErrors.length > 25) {
      serverStore.recentErrors.pop();
    }
  }
}

function resolveAllowedOrigin(): string {
  const raw = process.env.APP_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  try {
    return new URL(raw).origin;
  } catch {
    return "http://localhost:3000";
  }
}

function jsonResponse(data: any, status = 200, startMs?: number, path?: string) {
  const durationMs = startMs !== undefined ? Math.max(1, Date.now() - startMs) : undefined;
  if (startMs !== undefined && path !== undefined) {
    recordTelemetry(startMs, path, status, data?.message);
    if (status >= 500 || status === 429) {
      console.warn(
        JSON.stringify({
          level: status >= 500 ? "error" : "warn",
          requestId: crypto.randomUUID(),
          route: path,
          status,
          durationMs,
          category: status >= 500 ? "server_error" : "rate_limit",
        })
      );
    }
  }
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Access-Control-Allow-Origin": resolveAllowedOrigin(),
      "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      Vary: "Origin",
    },
  });
}

function computeVehicleAvailability(vehicleId: string, start: Date, end: Date) {
  const vehicle = serverStore.vehicles.find((v) => v.id === vehicleId);
  if (!vehicle || vehicle.isDeleted) {
    return { available: false, reason: "Vehicle not found" };
  }
  if (vehicle.status !== "AVAILABLE") {
    return { available: false, reason: `Vehicle status is ${vehicle.status.toLowerCase()}` };
  }
  if (vehicle.approvalStatus !== "APPROVED") {
    return { available: false, reason: "Vehicle listing is pending admin approval" };
  }
  const agency = serverStore.agencies.find((a) => a.id === vehicle.agencyId);
  if (agency && !agency.isApproved) {
    return { available: false, reason: "Rental agency is currently suspended" };
  }

  expireStalePendingBookings();

  const conflictingBooking = serverStore.bookings.find((b) => {
    if (b.vehicleId !== vehicleId) return false;
    if (!["PENDING", "APPROVED", "ACTIVE"].includes(b.status)) return false;
    const bStart = new Date(b.startDate);
    const bEnd = new Date(b.endDate);
    return start < bEnd && end > bStart;
  });

  if (conflictingBooking) {
    return {
      available: false,
      reason: `Reserved from ${new Date(conflictingBooking.startDate).toLocaleDateString("en-IN")} to ${new Date(conflictingBooking.endDate).toLocaleDateString("en-IN")}`,
    };
  }

  const maintConflict = serverStore.maintenanceBlocks.find((m) => {
    if (m.vehicleId !== vehicleId) return false;
    if (!["SCHEDULED", "IN_PROGRESS"].includes(m.status)) return false;
    const mStart = new Date(m.startDate);
    const mEnd = new Date(m.endDate);
    return start < mEnd && end > mStart;
  });

  if (maintConflict) {
    return {
      available: false,
      reason: `Scheduled maintenance: ${maintConflict.reason}`,
    };
  }

  return { available: true };
}

function computeRealAnalytics() {
  expireStalePendingBookings();
  const activeVehicles = serverStore.vehicles.filter((v) => !v.isDeleted);
  const totalVehicles = activeVehicles.length;
  const availableVehicles = activeVehicles.filter(
    (v) => v.status === "AVAILABLE" && v.approvalStatus === "APPROVED"
  ).length;
  const maintenanceVehicles = activeVehicles.filter((v) => v.status === "MAINTENANCE").length;
  const pendingVehicleApprovals = activeVehicles.filter((v) => v.approvalStatus === "PENDING").length;

  const bookings = serverStore.bookings;
  const activeBookings = bookings.filter((b) => b.status === "ACTIVE").length;
  const completedBookings = bookings.filter((b) => b.status === "COMPLETED").length;
  const cancelledBookings = bookings.filter((b) => b.status === "CANCELLED").length;
  const pendingBookings = bookings.filter((b) => b.status === "PENDING").length;
  const approvedOrActive = bookings.filter((b) =>
    ["APPROVED", "ACTIVE", "COMPLETED"].includes(b.status)
  ).length;

  // Rented vehicles = distinct vehicles with currently ACTIVE bookings
  const rentedVehicleIds = new Set(
    bookings.filter((b) => b.status === "ACTIVE").map((b) => b.vehicleId)
  );
  const rentedVehicles = rentedVehicleIds.size;

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  let twoWheelerRevenue = 0;
  let fourWheelerRevenue = 0;
  let totalRevenue = 0;
  let monthlyRevenue = 0;

  const agencyStatsMap = new Map<
    string,
    { agencyId: string; agencyName: string; city: string; bookingsCount: number; revenue: number }
  >();
  for (const ag of serverStore.agencies) {
    agencyStatsMap.set(ag.id, {
      agencyId: ag.id,
      agencyName: ag.name,
      city: ag.city,
      bookingsCount: 0,
      revenue: 0,
    });
  }

  const cityStatsMap = new Map<string, { city: string; bookingsCount: number; revenue: number }>();

  for (const b of bookings) {
    const v = serverStore.vehicles.find((veh) => veh.id === b.vehicleId);
    const ag = v ? serverStore.agencies.find((a) => a.id === v.agencyId) : undefined;
    const city = ag?.city || v?.agency?.city || "Other";

    if (!cityStatsMap.has(city)) {
      cityStatsMap.set(city, { city, bookingsCount: 0, revenue: 0 });
    }
    const cityEntry = cityStatsMap.get(city)!;
    cityEntry.bookingsCount += 1;

    if (ag && agencyStatsMap.has(ag.id)) {
      agencyStatsMap.get(ag.id)!.bookingsCount += 1;
    }

    if (["ACTIVE", "COMPLETED"].includes(b.status)) {
      totalRevenue += b.totalAmount;
      if (new Date(b.createdAt) >= monthStart) {
        monthlyRevenue += b.totalAmount;
      }
      if (v?.type === "TWO_WHEELER") {
        twoWheelerRevenue += b.totalAmount;
      } else {
        fourWheelerRevenue += b.totalAmount;
      }
      cityEntry.revenue += b.totalAmount;
      if (ag && agencyStatsMap.has(ag.id)) {
        agencyStatsMap.get(ag.id)!.revenue += b.totalAmount;
      }
    }
  }

  // Real conflict check across all active/approved bookings
  let conflictCount = 0;
  const activeOrApproved = bookings.filter((b) =>
    ["APPROVED", "ACTIVE"].includes(b.status)
  );
  for (let i = 0; i < activeOrApproved.length; i++) {
    for (let j = i + 1; j < activeOrApproved.length; j++) {
      const a = activeOrApproved[i];
      const b = activeOrApproved[j];
      if (
        a.vehicleId === b.vehicleId &&
        new Date(a.startDate) < new Date(b.endDate) &&
        new Date(a.endDate) > new Date(b.startDate)
      ) {
        conflictCount += 1;
      }
    }
  }

  const totalCustomers = serverStore.users.filter((u) => u.role === "CUSTOMER").length;
  const approvedAgencies = serverStore.agencies.filter((a) => a.isApproved).length;
  const utilizationRate = totalVehicles > 0 ? Math.round((rentedVehicles / totalVehicles) * 100) : 0;
  const conversionRate =
    bookings.length > 0 ? Math.round((approvedOrActive / bookings.length) * 100) : 0;
  const conflictRate =
    bookings.length > 0 ? Math.round((conflictCount / bookings.length) * 1000) / 10 : 0;

  const revenueByLocation = Array.from(cityStatsMap.values())
    .map((entry) => ({
      ...entry,
      revenue: Math.round(entry.revenue * 100) / 100,
      fleetSharePercent:
        totalVehicles > 0
          ? Math.round(
              (activeVehicles.filter((v) => (v.agency?.city || "Other") === entry.city).length /
                totalVehicles) *
                100
            )
          : 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  const revenueByAgency = Array.from(agencyStatsMap.values())
    .map((entry) => ({ ...entry, revenue: Math.round(entry.revenue * 100) / 100 }))
    .sort((a, b) => b.revenue - a.revenue);

  return {
    overview: {
      totalUsers: serverStore.users.length,
      totalCustomers,
      totalAgencies: serverStore.agencies.length,
      approvedAgencies,
      totalVehicles,
      availableVehicles,
      rentedVehicles,
      maintenanceVehicles,
      totalBookings: bookings.length,
      activeBookings,
      completedBookings,
      cancelledBookings,
      pendingBookings,
      totalRevenue: Math.round(totalRevenue * 100) / 100,
      monthlyRevenue: Math.round(monthlyRevenue * 100) / 100,
      pendingVehicleApprovals,
    },
    kpis: {
      utilizationRate,
      conversionRate,
      conversionFormula: "(Approved + Active + Completed Bookings) / Total Bookings",
      conflictRate,
      conflictCount,
      monthlyActiveUsers: serverStore.users.filter((u) => u.isActive).length,
    },
    revenueBreakdown: {
      twoWheelerRevenue: Math.round(twoWheelerRevenue * 100) / 100,
      fourWheelerRevenue: Math.round(fourWheelerRevenue * 100) / 100,
    },
    revenueByLocation,
    revenueByAgency,
    metadata: {
      reportingPeriod: "All-Time to Date",
      lastRefreshedAt: new Date().toISOString(),
    },
  };
}

function getHealthSnapshot(startMs: number) {
  const probeStart = Date.now();
  const userCount = serverStore.users.length;
  const vehicleCount = serverStore.vehicles.length;
  const latencyMs = Math.max(1, Date.now() - probeStart + (Date.now() - startMs));
  const avgLatencyMs =
    serverStore.recentLatenciesMs.length > 0
      ? Math.round(
          serverStore.recentLatenciesMs.reduce((a, b) => a + b, 0) /
            serverStore.recentLatenciesMs.length
        )
      : latencyMs;

  const isHealthy = userCount >= 0 && vehicleCount >= 0 && serverStore.errorCount < 10 && avgLatencyMs < 1500;
  const status: "Healthy" | "Degraded" | "Unavailable" = isHealthy ? "Healthy" : "Degraded";

  return {
    status,
    mode: "nextjs-serverless",
    database: "in-memory-store",
    latencyMs,
    avgLatencyMs,
    uptimeSeconds: Math.floor((Date.now() - serverStore.startedAt) / 1000),
    requestCount: serverStore.requestCount,
    errorCount: serverStore.errorCount,
    timestamp: new Date().toISOString(),
  };
}

export async function OPTIONS() {
  return jsonResponse({ ok: true });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ route: string[] }> }
) {
  const startMs = Date.now();
  const { route } = await params;
  const path = route.join("/");
  const { searchParams } = new URL(request.url);

  // 1. Health check (public, real DB readiness probe)
  if (path === "health") {
    const dbStatus = await checkDatabaseReady();
    const mustRequireDb = process.env.VERCEL === "1" || process.env.REQUIRE_POSTGRES === "true";
    const snapshot = getHealthSnapshot(startMs);

    if (mustRequireDb && !dbStatus.connected) {
      return jsonResponse(
        {
          ...snapshot,
          status: "Unavailable",
          database: "disconnected",
          error: dbStatus.error || "PostgreSQL is not configured or unreachable",
        },
        503,
        startMs,
        path
      );
    }

    const performanceStatus = snapshot.avgLatencyMs >= 1500 ? "slow" : "normal";
    const healthStatus: "Healthy" | "Degraded" = !dbStatus.connected
      ? "Degraded"
      : serverStore.errorCount >= 10 || dbStatus.latencyMs > 2500
      ? "Degraded"
      : "Healthy";

    return jsonResponse(
      {
        ...snapshot,
        status: healthStatus,
        performanceStatus,
        database: dbStatus.connected ? "postgresql-connected" : "in-memory-dev",
        dbLatencyMs: dbStatus.latencyMs,
      },
      200,
      startMs,
      path
    );
  }

  const dbGate = await ensureDatabaseGate();
  if (dbGate.errorResponse) return dbGate.errorResponse;

  // 1b. Current authenticated user profile: GET /auth/me
  if (path === "auth/me") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    return jsonResponse(
      { success: true, data: dbGate.usePg ? sanitizePgUser(auth.user!) : sanitizeUserPublic(auth.user!) },
      200,
      startMs,
      path
    );
  }

  // 1c. Active sessions: GET /auth/sessions
  if (path === "auth/sessions") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const sessions = await pgGetSessions(auth.user!.id, auth.payload?.sid);
      return jsonResponse({ success: true, data: sessions }, 200, startMs, path);
    }
    const now = Date.now();
    const sessions = serverStore.sessions
      .filter((s) => s.userId === auth.user!.id && !s.revokedAt && s.expiresAt > now)
      .map((s) => ({
        id: s.id,
        userAgent: s.userAgent,
        ipAddress: s.ipAddress,
        createdAt: s.createdAt,
        expiresAt: new Date(s.expiresAt).toISOString(),
        isCurrent: s.id === auth.payload?.sid,
      }));
    return jsonResponse({ success: true, data: sessions }, 200, startMs, path);
  }

  // 1d. User notifications: GET /notifications
  if (path === "notifications") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const list = await pgGetNotifications(auth.user!.id);
      return jsonResponse({ success: true, data: list }, 200, startMs, path);
    }
    const list = serverStore.notifications.filter((n) => n.userId === auth.user!.id);
    return jsonResponse({ success: true, data: list }, 200, startMs, path);
  }

  // 2. Availability check: GET /bookings/availability
  if (path === "bookings/availability") {
    const vehicleId = searchParams.get("vehicleId");
    const startDateStr = searchParams.get("startDate");
    const endDateStr = searchParams.get("endDate");

    if (!vehicleId || !startDateStr || !endDateStr) {
      return jsonResponse({ message: "vehicleId, startDate, and endDate are required" }, 400, startMs, path);
    }
    const start = new Date(startDateStr);
    const end = new Date(endDateStr);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      return jsonResponse({ available: false, conflictReason: "Invalid pickup/return date range" }, 200, startMs, path);
    }

    const avail = computeVehicleAvailability(vehicleId, start, end);
    return jsonResponse({ success: true, data: { available: avail.available, conflictReason: avail.reason } }, 200, startMs, path);
  }

  // 3. Quote Calculation: GET /bookings/quote
  if (path === "bookings/quote") {
    const vehicleId = searchParams.get("vehicleId");
    const startDateStr = searchParams.get("startDate");
    const endDateStr = searchParams.get("endDate");

    if (!vehicleId || !startDateStr || !endDateStr) {
      return jsonResponse({ message: "vehicleId, startDate, and endDate are required" }, 400, startMs, path);
    }

    const vehicle: any = dbGate.usePg
      ? await pgGetVehicleById(vehicleId)
      : serverStore.vehicles.find((v) => v.id === vehicleId && !v.isDeleted);
    if (!vehicle) {
      return jsonResponse({ message: "Vehicle not found" }, 404, startMs, path);
    }

    const start = new Date(startDateStr);
    const end = new Date(endDateStr);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      return jsonResponse({ message: "Return date/time must be after pickup date/time" }, 400, startMs, path);
    }

    const diffMs = end.getTime() - start.getTime();
    const totalDays = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));

    const { dailyRate, weeklyRate, monthlyRate, securityDeposit } = vehicle.pricing;

    let hasWeekendDays = false;
    const curDate = new Date(start);
    while (curDate < end) {
      const day = curDate.getUTCDay();
      if (day === 5 || day === 6 || day === 0) {
        hasWeekendDays = true;
        break;
      }
      curDate.setDate(curDate.getDate() + 1);
    }
    const surgeMultiplier = hasWeekendDays ? 1.05 : 1.0;
    const effectiveDailyRate = Math.round(dailyRate * surgeMultiplier);

    let durationType: "DAILY" | "WEEKLY" | "MONTHLY" = "DAILY";
    let basePrice = 0;
    const standardDailyTotal = totalDays * effectiveDailyRate;

    if (totalDays >= 30) {
      durationType = "MONTHLY";
      const months = Math.floor(totalDays / 30);
      const remainingDays = totalDays % 30;
      const weeks = Math.floor(remainingDays / 7);
      const days = remainingDays % 7;
      basePrice = months * monthlyRate + weeks * weeklyRate + days * dailyRate;
    } else if (totalDays >= 7) {
      durationType = "WEEKLY";
      const weeks = Math.floor(totalDays / 7);
      const days = totalDays % 7;
      basePrice = weeks * weeklyRate + days * dailyRate;
      if (basePrice > monthlyRate) {
        basePrice = monthlyRate;
        durationType = "MONTHLY";
      }
    } else {
      durationType = "DAILY";
      basePrice = totalDays * effectiveDailyRate;
      if (basePrice > weeklyRate) {
        basePrice = weeklyRate;
        durationType = "WEEKLY";
      }
    }

    const discountAmount = Math.max(0, standardDailyTotal - Number(basePrice));
    const taxAmount = Math.round(Number(basePrice) * 0.18 * 100) / 100;
    const totalAmount = Number(basePrice) + taxAmount + Number(securityDeposit ?? 0);

    let availability: { available: boolean; reason?: string };
    if (dbGate.usePg) {
      if (vehicle.status !== "AVAILABLE") {
        availability = { available: false, reason: `Vehicle is currently ${vehicle.status}` };
      } else if (vehicle.approvalStatus !== "APPROVED") {
        availability = { available: false, reason: "Vehicle listing is pending admin approval" };
      } else {
        const bookedOverlap = (vehicle.bookedRanges || []).find(
          (b: any) => start < new Date(b.endDate) && end > new Date(b.startDate)
        );
        const maintOverlap = (vehicle.maintenanceRanges || []).find(
          (m: any) => start < new Date(m.endDate) && end > new Date(m.startDate)
        );
        if (bookedOverlap) {
          availability = { available: false, reason: "Vehicle is already reserved for these dates" };
        } else if (maintOverlap) {
          availability = { available: false, reason: `Scheduled maintenance: ${maintOverlap.reason}` };
        } else {
          availability = { available: true };
        }
      }
    } else {
      availability = computeVehicleAvailability(vehicleId, start, end);
    }

    const applicableRate =
      durationType === "MONTHLY"
        ? monthlyRate
        : durationType === "WEEKLY"
        ? weeklyRate
        : effectiveDailyRate;

    const rateLabel =
      durationType === "MONTHLY"
        ? "Monthly Tier Rate"
        : durationType === "WEEKLY"
        ? "Weekly Tier Rate"
        : hasWeekendDays
        ? "Weekend Daily Rate"
        : "Standard Daily Rate";

    return jsonResponse(
      {
        success: true,
        data: {
          vehicleId,
          startDate: start.toISOString(),
          endDate: end.toISOString(),
          totalDays,
          durationType,
          applicableRate,
          rateLabel,
          pricingTier: { dailyRate, weeklyRate, monthlyRate },
          basePrice,
          discountAmount,
          taxAmount,
          securityDeposit,
          totalAmount,
          currency: vehicle.pricing.currency || "INR",
          isAvailable: availability.available,
          conflictReason: availability.reason,
          surgeApplied: hasWeekendDays,
          surgePercentage: hasWeekendDays ? 5 : 0,
          gstRate: 18,
          breakdownText: `${totalDays} Day${totalDays > 1 ? "s" : ""} (${durationType.toLowerCase()} plan${hasWeekendDays ? ", weekend rate" : ""})`,
        },
      },
      200,
      startMs,
      path
    );
  }

  // 4. Vehicles list: GET /vehicles (public catalog)
  if (path === "vehicles") {
    if (dbGate.usePg) {
      const pgRes = await pgGetVehicles(searchParams);
      return jsonResponse(pgRes, 200, startMs, path);
    }
    const approvedAgencyIds = new Set(
      serverStore.agencies.filter((a) => a.isApproved).map((a) => a.id)
    );

    let list = serverStore.vehicles.filter(
      (v) =>
        !v.isDeleted &&
        v.approvalStatus === "APPROVED" &&
        (approvedAgencyIds.size === 0 || approvedAgencyIds.has(v.agencyId))
    );

    const type = searchParams.get("type");
    if (type) list = list.filter((v) => v.type === type);

    const category = searchParams.get("category");
    if (category) list = list.filter((v) => v.category === category);

    const fuelType = searchParams.get("fuelType");
    if (fuelType) list = list.filter((v) => v.fuelType === fuelType);

    const transmission = searchParams.get("transmission");
    if (transmission) list = list.filter((v) => v.transmission === transmission);

    const seatingCapacity = searchParams.get("seatingCapacity");
    if (seatingCapacity) {
      const minSeats = parseInt(seatingCapacity, 10);
      if (!Number.isNaN(minSeats)) list = list.filter((v) => v.seatingCapacity >= minSeats);
    }

    const minRating = searchParams.get("minRating");
    if (minRating) {
      const minR = parseFloat(minRating);
      if (!Number.isNaN(minR)) list = list.filter((v) => (v as any).averageRating >= minR);
    }

    const city = searchParams.get("city");
    if (city) {
      list = list.filter((v) => v.agency?.city.toLowerCase().includes(city.toLowerCase()));
    }

    const minPrice = searchParams.get("minPrice");
    if (minPrice) {
      const min = parseFloat(minPrice);
      if (!Number.isNaN(min)) list = list.filter((v) => v.pricing.dailyRate >= min);
    }

    const maxPrice = searchParams.get("maxPrice");
    if (maxPrice) {
      const max = parseFloat(maxPrice);
      if (!Number.isNaN(max)) list = list.filter((v) => v.pricing.dailyRate <= max);
    }

    const search = searchParams.get("search");
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(
        (v) =>
          v.brand.toLowerCase().includes(q) ||
          v.model.toLowerCase().includes(q) ||
          v.description.toLowerCase().includes(q)
      );
    }

    const startDate = searchParams.get("startDate");
    const endDate = searchParams.get("endDate");
    if (startDate && endDate) {
      const s = new Date(startDate);
      const e = new Date(endDate);
      if (!Number.isNaN(s.getTime()) && !Number.isNaN(e.getTime()) && e > s) {
        list = list.filter((v) => computeVehicleAvailability(v.id, s, e).available);
      }
    }

    const sortBy = searchParams.get("sortBy") || "createdAt";
    const sortOrder = searchParams.get("sortOrder") || "desc";

    const bookingCountByVehicle = new Map<string, number>();
    for (const b of serverStore.bookings) {
      bookingCountByVehicle.set(b.vehicleId, (bookingCountByVehicle.get(b.vehicleId) || 0) + 1);
    }

    list.sort((a, b) => {
      if (sortBy === "dailyRate") {
        return sortOrder === "asc"
          ? a.pricing.dailyRate - b.pricing.dailyRate
          : b.pricing.dailyRate - a.pricing.dailyRate;
      }
      if (sortBy === "rating") {
        const ra = (a as any).averageRating || 0;
        const rb = (b as any).averageRating || 0;
        return rb - ra;
      }
      if (sortBy === "popular") {
        return (bookingCountByVehicle.get(b.id) || 0) - (bookingCountByVehicle.get(a.id) || 0);
      }
      return sortOrder === "asc"
        ? new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
    const limit = Math.max(1, Math.min(50, parseInt(searchParams.get("limit") || "12", 10) || 12));
    const total = list.length;
    const startIndex = (page - 1) * limit;
    const paginated = list.slice(startIndex, startIndex + limit);

    return jsonResponse(
      {
        success: true,
        count: paginated.length,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        data: paginated,
      },
      200,
      startMs,
      path
    );
  }

  // 5. Vehicle Detail: GET /vehicles/:id
  if (route[0] === "vehicles" && route.length === 2) {
    const id = route[1];
    if (dbGate.usePg) {
      const pgVeh = await pgGetVehicleById(id);
      if (!pgVeh) return jsonResponse({ message: "Vehicle not found" }, 404, startMs, path);
      return jsonResponse({ success: true, data: pgVeh }, 200, startMs, path);
    }
    const vehicle = serverStore.vehicles.find((v) => v.id === id && !v.isDeleted);
    if (!vehicle) {
      return jsonResponse({ message: "Vehicle not found" }, 404, startMs, path);
    }
    expireStalePendingBookings();
    const bookedRanges = serverStore.bookings
      .filter((b) => b.vehicleId === id && ["PENDING", "APPROVED", "ACTIVE"].includes(b.status))
      .map((b) => ({ startDate: b.startDate, endDate: b.endDate, status: b.status }));
    const maintenanceRanges = serverStore.maintenanceBlocks
      .filter((m) => m.vehicleId === id && ["SCHEDULED", "IN_PROGRESS"].includes(m.status))
      .map((m) => ({ startDate: m.startDate, endDate: m.endDate, reason: m.reason }));

    return jsonResponse(
      { success: true, data: { ...vehicle, bookedRanges, maintenanceRanges } },
      200,
      startMs,
      path
    );
  }

  // 5b. Saved Vehicles: GET /customer/saved-vehicles
  if (path === "customer/saved-vehicles") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const vehicles = await pgGetSavedVehicles(auth.user!.id);
      return jsonResponse({ success: true, data: vehicles }, 200, startMs, path);
    }
    const ids = serverStore.savedVehiclesByUser[auth.user!.id] || [];
    const vehicles = serverStore.vehicles.filter((v) => ids.includes(v.id) && !v.isDeleted);
    return jsonResponse({ success: true, data: vehicles }, 200, startMs, path);
  }

  // 6. Bookings: Customer (Authenticated, scoped to own bookings)
  if (path === "bookings/customer") {
    const auth = await requireRolesAsync(request, ["CUSTOMER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const data = await pgGetCustomerBookings(auth.user!.id, auth.user!.role === "ADMIN");
      return jsonResponse({ success: true, count: data.length, data }, 200, startMs, path);
    }
    expireStalePendingBookings();

    const enriched = serverStore.bookings
      .filter((b) => auth.user!.role === "ADMIN" || b.customerId === auth.user!.id)
      .map((b) => ({
        ...b,
        vehicle: serverStore.vehicles.find((v) => v.id === b.vehicleId),
      }));
    return jsonResponse({ success: true, count: enriched.length, data: enriched }, 200, startMs, path);
  }

  // 7. Bookings: Agency (Agency Owner or Admin, scoped to agency)
  if (path === "bookings/agency") {
    const auth = await requireRolesAsync(request, ["AGENCY_OWNER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const data = await pgGetAgencyBookings(auth.user!.agency?.id, auth.user!.role === "ADMIN");
      return jsonResponse({ success: true, count: data.length, data }, 200, startMs, path);
    }
    expireStalePendingBookings();

    const agencyId = auth.user!.agency?.id;
    const enriched = serverStore.bookings
      .filter((b) => {
        if (auth.user!.role === "ADMIN") return true;
        const v = serverStore.vehicles.find((veh) => veh.id === b.vehicleId);
        return v?.agencyId === agencyId;
      })
      .map((b) => ({
        ...b,
        vehicle: serverStore.vehicles.find((v) => v.id === b.vehicleId),
        customer: sanitizeCustomer(serverStore.users.find((u) => u.id === b.customerId)),
      }));
    return jsonResponse({ success: true, count: enriched.length, data: enriched }, 200, startMs, path);
  }

  // 8. Bookings: All (Admin only)
  if (path === "bookings/all") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const data = await pgGetAllBookings();
      return jsonResponse({ success: true, count: data.length, data }, 200, startMs, path);
    }
    expireStalePendingBookings();

    const enriched = serverStore.bookings.map((b) => ({
      ...b,
      vehicle: serverStore.vehicles.find((v) => v.id === b.vehicleId),
      customer: sanitizeCustomer(serverStore.users.find((u) => u.id === b.customerId)),
    }));
    return jsonResponse({ success: true, count: enriched.length, data: enriched }, 200, startMs, path);
  }

  // 9. Agency Dashboard (Agency Owner or Admin)
  if (path === "agencies/dashboard") {
    const auth = await requireRolesAsync(request, ["AGENCY_OWNER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      return jsonResponse({ success: true, data: await pgGetAgencyDashboard(auth.user!) }, 200, startMs, path);
    }
    expireStalePendingBookings();

    const agencyId = auth.user!.agency?.id;
    const agencyVehicles = serverStore.vehicles.filter(
      (v) => !v.isDeleted && (auth.user!.role === "ADMIN" || v.agencyId === agencyId)
    );
    const vehicleIds = new Set(agencyVehicles.map((v) => v.id));
    const agencyBookings = serverStore.bookings.filter((b) => vehicleIds.has(b.vehicleId));

    const totalVehicles = agencyVehicles.length;
    const availableVehicles = agencyVehicles.filter(
      (v) => v.status === "AVAILABLE" && v.approvalStatus === "APPROVED"
    ).length;
    const pendingBookings = agencyBookings.filter((b) => b.status === "PENDING").length;
    const activeRentals = agencyBookings.filter((b) => b.status === "ACTIVE").length;
    const totalRevenue = agencyBookings
      .filter((b) => ["ACTIVE", "COMPLETED"].includes(b.status))
      .reduce((sum, b) => sum + b.totalAmount, 0);

    const recentBookings = agencyBookings.slice(0, 5).map((b) => ({
      ...b,
      vehicle: serverStore.vehicles.find((v) => v.id === b.vehicleId),
      customer: sanitizeCustomer(serverStore.users.find((u) => u.id === b.customerId)),
    }));

    const utilizationRate = totalVehicles > 0 ? Math.round((activeRentals / totalVehicles) * 100) : 0;

    return jsonResponse(
      {
        success: true,
        data: {
          totalVehicles,
          availableVehicles,
          pendingBookings,
          activeRentals,
          totalRevenue,
          utilizationRate,
          recentBookings,
        },
      },
      200,
      startMs,
      path
    );
  }

  // 10. Agency Vehicles (Agency Owner or Admin)
  if (path === "agencies/vehicles") {
    const auth = await requireRolesAsync(request, ["AGENCY_OWNER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const list = await pgGetAgencyVehicles(auth.user!);
      return jsonResponse({ success: true, count: list.length, data: list }, 200, startMs, path);
    }

    const agencyId = auth.user!.agency?.id;
    const list = serverStore.vehicles.filter(
      (v) => !v.isDeleted && (auth.user!.role === "ADMIN" || v.agencyId === agencyId)
    );
    return jsonResponse({ success: true, count: list.length, data: list }, 200, startMs, path);
  }

  // 11. Agency Maintenance Blocks (Agency Owner or Admin)
  if (path === "agencies/maintenance") {
    const auth = await requireRolesAsync(request, ["AGENCY_OWNER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const list = await pgGetAgencyMaintenance(auth.user!);
      return jsonResponse({ success: true, count: list.length, data: list }, 200, startMs, path);
    }

    const agencyId = auth.user!.agency?.id;
    const enriched = serverStore.maintenanceBlocks
      .map((m) => ({
        ...m,
        vehicle: serverStore.vehicles.find((v) => v.id === m.vehicleId),
      }))
      .filter((m) => auth.user!.role === "ADMIN" || m.vehicle?.agencyId === agencyId);

    return jsonResponse({ success: true, count: enriched.length, data: enriched }, 200, startMs, path);
  }

  // 12. Admin Analytics (Admin only, computed from real records)
  if (path === "admin/analytics") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      return jsonResponse({ success: true, data: await pgGetAdminAnalytics() }, 200, startMs, path);
    }
    return jsonResponse({ success: true, data: computeRealAnalytics() }, 200, startMs, path);
  }

  // 13. Admin Health Diagnostics (Admin only)
  if (path === "admin/health") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    const snapshot = getHealthSnapshot(startMs);
    const dbStatus = await checkDatabaseReady();
    const mem = process.memoryUsage();
    let storeCounts = {
      users: serverStore.users.length,
      agencies: serverStore.agencies.length,
      vehicles: serverStore.vehicles.length,
      bookings: serverStore.bookings.length,
    };
    if (dbGate.usePg) {
      const prisma = getPrismaClient()!;
      const [users, agencies, vehicles, bookings] = await Promise.all([
        prisma.user.count(),
        prisma.agency.count(),
        prisma.vehicle.count({ where: { isDeleted: false } }),
        prisma.booking.count(),
      ]);
      storeCounts = { users, agencies, vehicles, bookings };
    }
    return jsonResponse(
      {
        success: true,
        data: {
          ...snapshot,
          status: dbStatus.connected ? snapshot.status : "Degraded",
          database: dbStatus.connected ? "postgresql-connected" : "in-memory-dev",
          latencyMs: dbStatus.connected ? dbStatus.latencyMs : snapshot.latencyMs,
          memoryMb: {
            rss: Math.round(mem.rss / 1024 / 1024),
            heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
            heapTotal: Math.round(mem.heapTotal / 1024 / 1024),
          },
          recentErrors: serverStore.recentErrors,
          storeCounts,
        },
      },
      200,
      startMs,
      path
    );
  }

  // 14. Admin Users (Admin only, stripped of sensitive fields)
  if (path === "admin/users") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const users = await pgGetAdminUsers(searchParams);
      return jsonResponse({ success: true, count: users.length, data: users }, 200, startMs, path);
    }
    const safeUsers = serverStore.users.map(sanitizeUserPublic);
    return jsonResponse({ success: true, count: safeUsers.length, data: safeUsers }, 200, startMs, path);
  }

  // 15. Admin Agencies (Admin only)
  if (path === "admin/agencies") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const agencies = await pgGetAdminAgencies();
      return jsonResponse({ success: true, count: agencies.length, data: agencies }, 200, startMs, path);
    }
    return jsonResponse({ success: true, count: serverStore.agencies.length, data: serverStore.agencies }, 200, startMs, path);
  }

  // 16. Admin Vehicles (Admin only)
  if (path === "admin/vehicles") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const vehicles = await pgGetAdminVehicles();
      return jsonResponse({ success: true, count: vehicles.length, data: vehicles }, 200, startMs, path);
    }
    return jsonResponse({ success: true, count: serverStore.vehicles.length, data: serverStore.vehicles }, 200, startMs, path);
  }

  // 17. Admin Audit Logs (Admin only)
  if (path === "admin/audit-logs") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const logs = await pgGetAuditLogs();
      return jsonResponse({ success: true, count: logs.length, data: logs }, 200, startMs, path);
    }
    return jsonResponse({ success: true, count: serverStore.auditLogs.length, data: serverStore.auditLogs }, 200, startMs, path);
  }

  // 18. Beta Registration Mode Status (public boolean, no secrets)
  if (path === "auth/beta-status") {
    return jsonResponse(
      { success: true, data: { inviteOnly: isBetaInviteOnlyEnabled() } },
      200,
      startMs,
      path
    );
  }

  // 19. Admin Beta Invitations List (Admin only, tokenHash omitted)
  if (path === "admin/beta-invitations") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (!dbGate.usePg) {
      return jsonResponse({ message: "PostgreSQL required for beta invitations" }, 503, startMs, path);
    }
    const list = await pgListBetaInvitations();
    return jsonResponse({ success: true, count: list.length, data: list }, 200, startMs, path);
  }

  return jsonResponse({ message: `Route GET /api/v1/${path} not found` }, 404, startMs, path);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ route: string[] }> }
) {
  const startMs = Date.now();
  const { route } = await params;
  const path = route.join("/");
  const dbGate = await ensureDatabaseGate();
  if (dbGate.errorResponse) return dbGate.errorResponse;

  // 0. Resend Delivery Webhook (raw body Svix HMAC-SHA256 verification)
  if (path === "webhooks/resend") {
    const rawBody = await request.text();
    const secret = process.env.RESEND_WEBHOOK_SECRET || "";
    const valid = verifyResendWebhookSignature({
      rawBody,
      svixId: request.headers.get("svix-id"),
      svixTimestamp: request.headers.get("svix-timestamp"),
      svixSignature: request.headers.get("svix-signature"),
      secret,
    });
    if (!valid) {
      return jsonResponse({ message: "Invalid webhook signature" }, 401, startMs, path);
    }
    let event: any = {};
    try {
      event = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ message: "Invalid JSON payload" }, 400, startMs, path);
    }
    const result = await processResendWebhookEvent(event);
    return jsonResponse({ success: true, ...result }, 200, startMs, path);
  }

  const body = await request.json().catch(() => ({}));
  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "127.0.0.1";

  // 1. Auth: Login (rate limited + real password check + TOTP/recovery MFA + session tracking)
  if (path === "auth/login") {
    const allowed = dbGate.usePg
      ? (await checkPgRateLimit(`login:ip:${clientIp}`, 30, 15 * 60 * 1000)) &&
        (!body?.email || (await checkPgRateLimit(`login:acct:${hashRecipientEmail(String(body.email))}`, 10, 15 * 60 * 1000)))
      : checkAuthRateLimit(request);
    if (!allowed) {
      return jsonResponse(
        { message: "Too many login attempts. Please wait 15 minutes before retrying." },
        429,
        startMs,
        path
      );
    }

    if (dbGate.usePg) {
      const res = await pgLogin(body, request);
      return jsonResponse(
        { success: res.status === 200, message: res.message, ...(res.mfaRequired ? { mfaRequired: true } : {}), ...(res.data ? { data: res.data } : {}) },
        res.status,
        startMs,
        path
      );
    }

    const { email, password, mfaCode } = body;
    if (!email || !password) {
      return jsonResponse({ message: "Email and password are required" }, 400, startMs, path);
    }

    const user = serverStore.users.find((u) => u.email.toLowerCase() === String(email).toLowerCase());
    if (!user || !user.isActive || !verifyPasswordSync(String(password), user.passwordHash)) {
      return jsonResponse({ message: "Invalid email or password" }, 401, startMs, path);
    }

    if (user.mfaEnabled && user.mfaSecret) {
      if (!mfaCode) {
        return jsonResponse(
          { message: "Multi-factor authentication code required", mfaRequired: true },
          403,
          startMs,
          path
        );
      }
      const codeStr = String(mfaCode).trim();
      const totpOk = verifyTotpCode(user.mfaSecret, codeStr);
      let recoveryOk = false;
      if (!totpOk && Array.isArray(user.mfaRecoveryCodes)) {
        const hashedCode = hashTokenSha256(codeStr.toUpperCase());
        const idx = user.mfaRecoveryCodes.indexOf(hashedCode);
        if (idx !== -1) {
          recoveryOk = true;
          user.mfaRecoveryCodes.splice(idx, 1); // Single-use recovery code
        }
      }
      if (!totpOk && !recoveryOk) {
        return jsonResponse({ message: "Invalid MFA verification code" }, 401, startMs, path);
      }
    }

    const sid = `sess-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    const tokenPayload = {
      id: user.id,
      email: user.email,
      role: user.role,
      firstName: user.firstName,
      lastName: user.lastName,
      agencyId: user.agency?.id,
      sid,
    };
    const accessToken = signToken(tokenPayload, "access");
    const refreshToken = signToken(tokenPayload, "refresh");
    user.refreshToken = refreshToken;

    serverStore.sessions.unshift({
      id: sid,
      userId: user.id,
      refreshTokenHash: hashTokenSha256(refreshToken),
      userAgent: request.headers.get("user-agent") || "Unknown browser",
      ipAddress: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "127.0.0.1",
      revokedAt: null,
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
      createdAt: new Date().toISOString(),
    });

    return jsonResponse(
      {
        success: true,
        message: "Login successful",
        data: {
          user: sanitizeUserPublic(user),
          accessToken,
          refreshToken,
        },
      },
      200,
      startMs,
      path
    );
  }

  // 2. Auth: Register (rate limited + role allowlist + hashed password + verification email)
  if (path === "auth/register") {
    const allowed = dbGate.usePg
      ? await checkPgRateLimit(`register:ip:${clientIp}`, 30, 15 * 60 * 1000)
      : checkAuthRateLimit(request);
    if (!allowed) {
      return jsonResponse(
        { message: "Too many registration attempts. Please try again later." },
        429,
        startMs,
        path
      );
    }

    if (dbGate.usePg) {
      const res = await pgRegister(body, request);
      return jsonResponse(
        { success: res.status === 201, message: res.message, ...(res.data ? { data: res.data } : {}) },
        res.status,
        startMs,
        path
      );
    }

    const { email, password, firstName, lastName, role, agencyName, city } = body;
    if (!email || !password || String(password).length < 8) {
      return jsonResponse(
        { message: "Valid email and password (minimum 8 characters) are required" },
        400,
        startMs,
        path
      );
    }

    const existing = serverStore.users.find((u) => u.email.toLowerCase() === String(email).toLowerCase());
    if (existing) {
      return jsonResponse({ message: "Email is already registered" }, 400, startMs, path);
    }

    const safeRole: "CUSTOMER" | "AGENCY_OWNER" =
      role === "AGENCY_OWNER" ? "AGENCY_OWNER" : "CUSTOMER";
    const resolvedAgencyName = String(body.agency?.name || agencyName || "").trim();
    const resolvedCity = String(body.agency?.city || city || "Bengaluru").trim();

    const userId = `u-${Date.now()}`;
    const agencyId = safeRole === "AGENCY_OWNER" && resolvedAgencyName ? `ag-${Date.now()}` : undefined;
    const rawVerifyToken = crypto.randomBytes(24).toString("hex");

    const newUser: StoreUser = {
      id: userId,
      email: String(email).trim(),
      passwordHash: hashPasswordSync(String(password)),
      emailVerified: false,
      emailVerifiedAt: null,
      emailVerifyTokenHash: hashTokenSha256(rawVerifyToken),
      emailVerifyExpiresAt: Date.now() + 24 * 60 * 60 * 1000,
      emailVerifyResentAt: Date.now(),
      mfaEnabled: false,
      firstName: firstName || "User",
      lastName: lastName || "",
      phone: body.phone || null,
      role: safeRole,
      isActive: true,
      avatarUrl: null,
      createdAt: new Date().toISOString(),
      ...(agencyId
        ? {
            agency: {
              id: agencyId,
              name: resolvedAgencyName,
              city: resolvedCity,
            },
          }
        : {}),
    };

    serverStore.users.push(newUser);

    if (agencyId && agencyName) {
      serverStore.agencies.push({
        id: agencyId,
        userId: newUser.id,
        name: agencyName,
        description: "Independent rental fleet on RentiGo.",
        address: body.address || "100 Main St",
        city: city || "Bengaluru",
        state: body.state || "KA",
        postalCode: body.postalCode || "560001",
        contactPhone: body.phone || "+91 98000 00000",
        contactEmail: newUser.email,
        logoUrl: null,
        isApproved: false,
        createdAt: new Date().toISOString(),
      });
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
    const emailDelivery = await sendVerificationEmail(
      newUser.email,
      `${appUrl}/verify-email?token=${rawVerifyToken}`
    );

    const sid = `sess-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    const tokenPayload = {
      id: newUser.id,
      email: newUser.email,
      role: newUser.role,
      firstName: newUser.firstName,
      lastName: newUser.lastName,
      agencyId,
      sid,
    };
    const accessToken = signToken(tokenPayload, "access");
    const refreshToken = signToken(tokenPayload, "refresh");
    newUser.refreshToken = refreshToken;

    serverStore.sessions.unshift({
      id: sid,
      userId: newUser.id,
      refreshTokenHash: hashTokenSha256(refreshToken),
      userAgent: request.headers.get("user-agent") || "Unknown browser",
      ipAddress: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "127.0.0.1",
      revokedAt: null,
      expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000,
      createdAt: new Date().toISOString(),
    });

    return jsonResponse(
      {
        success: true,
        message: emailDelivery.delivered
          ? "Registration successful. Please check your email to verify your account."
          : "Registration successful. Email verification is pending (email provider not configured).",
        data: {
          user: sanitizeUserPublic(newUser),
          accessToken,
          refreshToken,
          emailDelivery,
        },
      },
      201,
      startMs,
      path
    );
  }

  // 3. Auth: Refresh Token
  if (path === "auth/refresh-token") {
    if (dbGate.usePg && !(await checkPgRateLimit(`refresh:ip:${clientIp}`, 60, 15 * 60 * 1000))) {
      return jsonResponse({ message: "Too many token refresh requests. Please try again later." }, 429, startMs, path);
    }
    const { refreshToken } = body;
    if (!refreshToken) {
      return jsonResponse({ message: "Refresh token required" }, 400, startMs, path);
    }
    if (dbGate.usePg) {
      const res = await pgRefreshToken(String(refreshToken));
      return jsonResponse({ success: res.status === 200, ...(res.message ? { message: res.message } : {}), ...(res.data ? { data: res.data } : {}) }, res.status, startMs, path);
    }

    const payload = verifyToken(String(refreshToken), "refresh");
    if (!payload) {
      return jsonResponse({ message: "Invalid or expired refresh token" }, 401, startMs, path);
    }

    const user = serverStore.users.find((u) => u.id === payload.id);
    if (!user || !user.isActive || user.refreshToken !== refreshToken) {
      return jsonResponse({ message: "Refresh token revoked or user inactive" }, 401, startMs, path);
    }

    const tokenPayload = {
      id: user.id,
      email: user.email,
      role: user.role,
      firstName: user.firstName,
      lastName: user.lastName,
      agencyId: user.agency?.id,
    };
    const newAccessToken = signToken(tokenPayload, "access");
    const newRefreshToken = signToken(tokenPayload, "refresh");
    user.refreshToken = newRefreshToken;

    return jsonResponse(
      {
        success: true,
        data: { accessToken: newAccessToken, refreshToken: newRefreshToken },
      },
      200,
      startMs,
      path
    );
  }

  // 4. Auth: Logout (revokes current session & refresh token)
  if (path === "auth/logout") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.user) {
      if (dbGate.usePg) {
        await pgLogout(auth.user.id, auth.payload?.sid);
      } else {
        auth.user.refreshToken = null;
        if (auth.payload?.sid) {
          const sess = serverStore.sessions.find((s) => s.id === auth.payload!.sid);
          if (sess) sess.revokedAt = new Date().toISOString();
        }
      }
    }
    return jsonResponse({ success: true, message: "Logged out successfully" }, 200, startMs, path);
  }

  // 4b. Auth: Verify Email (single-use SHA-256 token)
  if (path === "auth/verify-email") {
    const { token } = body;
    if (!token) {
      return jsonResponse({ message: "Verification token is required" }, 400, startMs, path);
    }
    if (dbGate.usePg) {
      const res = await pgVerifyEmail(String(token));
      return jsonResponse({ success: res.status === 200, message: res.message }, res.status, startMs, path);
    }
    const tokenHash = hashTokenSha256(String(token));
    const user = serverStore.users.find(
      (u) =>
        u.emailVerifyTokenHash === tokenHash &&
        u.emailVerifyExpiresAt &&
        u.emailVerifyExpiresAt > Date.now()
    );
    if (!user) {
      return jsonResponse({ message: "Invalid or expired email verification token" }, 400, startMs, path);
    }
    user.emailVerified = true;
    user.emailVerifiedAt = new Date().toISOString();
    user.emailVerifyTokenHash = null;
    user.emailVerifyExpiresAt = null;
    return jsonResponse({ success: true, message: "Email address verified successfully" }, 200, startMs, path);
  }

  // 4c. Auth: Resend Verification Email (60-second cooldown + persistent rate limit)
  if (path === "auth/resend-verification") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    const targetEmail = auth.user?.email || body.email;
    if (!targetEmail) {
      return jsonResponse({ message: "Email or authentication required" }, 400, startMs, path);
    }
    if (dbGate.usePg) {
      const ipOk = await checkPgRateLimit(`resend:ip:${clientIp}`, 15, 15 * 60 * 1000);
      const acctOk = await checkPgRateLimit(`resend:acct:${hashRecipientEmail(String(targetEmail))}`, 5, 15 * 60 * 1000);
      if (!ipOk || !acctOk) {
        return jsonResponse({ message: "Too many verification email requests. Please try again later." }, 429, startMs, path);
      }
      const res = await pgResendVerification(String(targetEmail));
      return jsonResponse({ success: res.status === 200, message: res.message, ...("data" in res && res.data ? { data: res.data } : {}) }, res.status, startMs, path);
    }
    const user = serverStore.users.find(
      (u) => u.email.toLowerCase() === String(targetEmail).toLowerCase()
    );
    if (!user) {
      return jsonResponse(
        { success: true, message: "If an account exists, a verification email has been sent." },
        200,
        startMs,
        path
      );
    }
    if (user.emailVerified) {
      return jsonResponse({ message: "Email address is already verified" }, 400, startMs, path);
    }
    if (user.emailVerifyResentAt && Date.now() - user.emailVerifyResentAt < 60 * 1000) {
      const waitSec = Math.ceil((60 * 1000 - (Date.now() - user.emailVerifyResentAt)) / 1000);
      return jsonResponse(
        { message: `Please wait ${waitSec} seconds before requesting another verification email.` },
        429,
        startMs,
        path
      );
    }
    const rawVerifyToken = crypto.randomBytes(24).toString("hex");
    user.emailVerifyTokenHash = hashTokenSha256(rawVerifyToken);
    user.emailVerifyExpiresAt = Date.now() + 24 * 60 * 60 * 1000;
    user.emailVerifyResentAt = Date.now();
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
    const emailDelivery = await sendVerificationEmail(
      user.email,
      `${appUrl}/verify-email?token=${rawVerifyToken}`
    );
    return jsonResponse(
      {
        success: true,
        message: emailDelivery.delivered
          ? "Verification email sent."
          : "Verification token rotated, but email provider is not configured.",
        data: { emailDelivery },
      },
      200,
      startMs,
      path
    );
  }

  // 5. Auth: Forgot Password
  if (path === "auth/forgot-password") {
    const { email } = body;
    if (!email) {
      return jsonResponse({ message: "Email is required" }, 400, startMs, path);
    }
    const allowed = dbGate.usePg
      ? (await checkPgRateLimit(`forgot:ip:${clientIp}`, 15, 15 * 60 * 1000)) &&
        (await checkPgRateLimit(`forgot:acct:${hashRecipientEmail(String(email))}`, 5, 15 * 60 * 1000))
      : checkAuthRateLimit(request);
    if (!allowed) {
      return jsonResponse({ message: "Too many reset requests. Please try again later." }, 429, startMs, path);
    }
    if (dbGate.usePg) {
      const res = await pgForgotPassword(String(email));
      return jsonResponse({ success: true, message: res.message }, 200, startMs, path);
    }
    const user = serverStore.users.find((u) => u.email.toLowerCase() === String(email).toLowerCase());
    if (user) {
      const token = crypto.randomBytes(20).toString("hex");
      serverStore.passwordResetTokens.push({
        token,
        userId: user.id,
        email: user.email,
        expiresAt: Date.now() + 15 * 60 * 1000,
      });
    }
    return jsonResponse(
      {
        success: true,
        message: "If an account exists for that email, a password reset link has been issued.",
      },
      200,
      startMs,
      path
    );
  }

  // 6. Auth: Reset Password
  if (path === "auth/reset-password") {
    const allowed = dbGate.usePg
      ? await checkPgRateLimit(`reset:ip:${clientIp}`, 15, 15 * 60 * 1000)
      : checkAuthRateLimit(request);
    if (!allowed) {
      return jsonResponse({ message: "Too many password reset attempts. Please try again later." }, 429, startMs, path);
    }
    const { token, newPassword } = body;
    if (!token || !newPassword || String(newPassword).length < 8) {
      return jsonResponse(
        { message: "Valid reset token and new password (min 8 chars) are required" },
        400,
        startMs,
        path
      );
    }
    if (dbGate.usePg) {
      const res = await pgResetPassword(String(token), String(newPassword));
      return jsonResponse({ success: res.status === 200, message: res.message }, res.status, startMs, path);
    }

    const idx = serverStore.passwordResetTokens.findIndex(
      (entry) => entry.token === token && entry.expiresAt > Date.now()
    );
    if (idx === -1) {
      return jsonResponse({ message: "Invalid or expired password reset token" }, 400, startMs, path);
    }

    const entry = serverStore.passwordResetTokens[idx];
    const user = serverStore.users.find((u) => u.id === entry.userId);
    if (!user) {
      return jsonResponse({ message: "User not found" }, 404, startMs, path);
    }

    user.passwordHash = hashPasswordSync(String(newPassword));
    user.refreshToken = null; // Invalidate active sessions
    serverStore.passwordResetTokens.splice(idx, 1);

    return jsonResponse({ success: true, message: "Password reset successfully. Please sign in." }, 200, startMs, path);
  }

  // 7. Auth: TOTP MFA Setup (generates Base32 secret + otpauth URL + 8 hashed recovery codes)
  if (path === "auth/mfa/setup") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg && !(await checkPgRateLimit(`mfa-setup:${auth.user!.id}`, 10, 15 * 60 * 1000))) {
      return jsonResponse({ message: "Too many MFA setup attempts. Please try again later." }, 429, startMs, path);
    }
    if (dbGate.usePg) {
      const data = await pgMfaSetup(auth.user!.id, auth.user!.email);
      return jsonResponse({ success: true, data }, 200, startMs, path);
    }
    const secret = generateBase32Secret();
    const otpauthUrl = buildOtpAuthUrl(auth.user!.email, secret, "RentiGo");
    const recovery = generateRecoveryCodes(8);
    auth.user!.pendingMfaSecret = secret;
    auth.user!.mfaRecoveryCodes = recovery.hashed;
    return jsonResponse(
      {
        success: true,
        data: {
          secret,
          otpauthUrl,
          recoveryCodes: recovery.plain,
        },
      },
      200,
      startMs,
      path
    );
  }

  // 7b. Auth: TOTP MFA Verify & Activate
  if (path === "auth/mfa/verify") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg && !(await checkPgRateLimit(`mfa-verify:${auth.user!.id}`, 10, 15 * 60 * 1000))) {
      return jsonResponse({ message: "Too many MFA verification attempts. Please try again later." }, 429, startMs, path);
    }
    const { code } = body;
    if (dbGate.usePg) {
      const res = await pgMfaVerify(auth.user!.id, String(code || ""));
      return jsonResponse({ success: res.status === 200, message: res.message, ...(res.data ? { data: res.data } : {}) }, res.status, startMs, path);
    }
    const secret = auth.user!.pendingMfaSecret;
    if (!secret) {
      return jsonResponse({ message: "No pending MFA setup found. Start setup first." }, 400, startMs, path);
    }
    if (!verifyTotpCode(secret, String(code || ""))) {
      return jsonResponse({ message: "Invalid 6-digit authenticator code" }, 400, startMs, path);
    }
    auth.user!.mfaSecret = secret;
    auth.user!.pendingMfaSecret = null;
    auth.user!.mfaEnabled = true;
    return jsonResponse({ success: true, message: "Multi-factor authentication enabled", data: { mfaEnabled: true } }, 200, startMs, path);
  }

  // 7c. Auth: TOTP MFA Disable (requires password reauthentication + TOTP/recovery code)
  if (path === "auth/mfa/disable") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg && !(await checkPgRateLimit(`mfa-disable:${auth.user!.id}`, 10, 15 * 60 * 1000))) {
      return jsonResponse({ message: "Too many MFA disable attempts. Please try again later." }, 429, startMs, path);
    }
    const { password, code } = body;
    if (dbGate.usePg) {
      const res = await pgMfaDisable(auth.user!.id, String(password || ""), String(code || ""));
      return jsonResponse({ success: res.status === 200, message: res.message, ...(res.data ? { data: res.data } : {}) }, res.status, startMs, path);
    }
    if (!password || !verifyPasswordSync(String(password), auth.user!.passwordHash)) {
      return jsonResponse({ message: "Current password verification failed" }, 401, startMs, path);
    }
    if (auth.user!.mfaEnabled && auth.user!.mfaSecret) {
      const codeStr = String(code || "").trim();
      const totpOk = verifyTotpCode(auth.user!.mfaSecret, codeStr);
      const hashedCode = hashTokenSha256(codeStr.toUpperCase());
      const recIdx = (auth.user!.mfaRecoveryCodes || []).indexOf(hashedCode);
      if (!totpOk && recIdx === -1) {
        return jsonResponse({ message: "Valid MFA or recovery code required" }, 401, startMs, path);
      }
    }
    auth.user!.mfaEnabled = false;
    auth.user!.mfaSecret = null;
    auth.user!.pendingMfaSecret = null;
    auth.user!.mfaRecoveryCodes = [];
    return jsonResponse({ success: true, message: "Multi-factor authentication disabled", data: { mfaEnabled: false } }, 200, startMs, path);
  }

  // 7d. Auth: Change Password (requires current password, revokes other sessions)
  if (path === "auth/change-password") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg && !(await checkPgRateLimit(`change-pw:${auth.user!.id}`, 10, 15 * 60 * 1000))) {
      return jsonResponse({ message: "Too many password change attempts. Please try again later." }, 429, startMs, path);
    }
    const { currentPassword, newPassword } = body;
    if (!newPassword || String(newPassword).length < 8) {
      return jsonResponse({ message: "New password must be at least 8 characters" }, 400, startMs, path);
    }
    if (dbGate.usePg) {
      const res = await pgChangePassword(auth.user!.id, auth.payload?.sid, String(currentPassword || ""), String(newPassword));
      return jsonResponse({ success: res.status === 200, message: res.message }, res.status, startMs, path);
    }
    if (!currentPassword || !verifyPasswordSync(String(currentPassword), auth.user!.passwordHash)) {
      return jsonResponse({ message: "Current password is incorrect" }, 401, startMs, path);
    }
    auth.user!.passwordHash = hashPasswordSync(String(newPassword));
    const currentSid = auth.payload?.sid;
    for (const s of serverStore.sessions) {
      if (s.userId === auth.user!.id && s.id !== currentSid && !s.revokedAt) {
        s.revokedAt = new Date().toISOString();
      }
    }
    return jsonResponse({ success: true, message: "Password changed and other sessions revoked." }, 200, startMs, path);
  }

  // 7e. Auth: Revoke Other Sessions
  if (path === "auth/sessions/revoke-others") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const revokedCount = await pgRevokeOtherSessions(auth.user!.id, auth.payload?.sid);
      return jsonResponse({ success: true, message: `Revoked ${revokedCount} other session(s).` }, 200, startMs, path);
    }
    const currentSid = auth.payload?.sid;
    let revokedCount = 0;
    for (const s of serverStore.sessions) {
      if (s.userId === auth.user!.id && s.id !== currentSid && !s.revokedAt) {
        s.revokedAt = new Date().toISOString();
        revokedCount += 1;
      }
    }
    return jsonResponse({ success: true, message: `Revoked ${revokedCount} other session(s).` }, 200, startMs, path);
  }

  // 7f. Auth: Account Deletion Request (requires password reauthentication)
  if (path === "auth/account/delete-request") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    const { password } = body;
    if (dbGate.usePg) {
      const res = await pgDeleteAccountRequest(auth.user!.id, String(password || ""));
      return jsonResponse({ success: res.status === 200, message: res.message }, res.status, startMs, path);
    }
    if (!password || !verifyPasswordSync(String(password), auth.user!.passwordHash)) {
      return jsonResponse({ message: "Password verification failed" }, 401, startMs, path);
    }
    auth.user!.deletionRequestedAt = new Date().toISOString();
    auth.user!.isActive = false;
    auth.user!.refreshToken = null;
    for (const s of serverStore.sessions) {
      if (s.userId === auth.user!.id && !s.revokedAt) {
        s.revokedAt = new Date().toISOString();
      }
    }
    return jsonResponse(
      { success: true, message: "Account deletion requested and active sessions revoked." },
      200,
      startMs,
      path
    );
  }

  // 8. Create Booking: POST /bookings (Authenticated, atomic lock + maintenance + duplicate check)
  if (path === "bookings") {
    const auth = await requireRolesAsync(request, ["CUSTOMER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    const { vehicleId, startDate, endDate, pickupLocation, dropoffLocation, notes } = body;
    if (!vehicleId || !startDate || !endDate) {
      return jsonResponse({ message: "vehicleId, startDate, and endDate are required" }, 400, startMs, path);
    }

    const start = new Date(startDate);
    const end = new Date(endDate);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
      return jsonResponse({ message: "Return date/time must be strictly after pickup date/time" }, 400, startMs, path);
    }

    if (dbGate.usePg) {
      const pgResult = await pgCreateBooking(auth.user!.id, body);
      if ("error" in pgResult) {
        return jsonResponse({ message: pgResult.error }, pgResult.status || 409, startMs, path);
      }
      return jsonResponse(
        {
          success: true,
          message: "Booking requested successfully! The agency will review your request shortly.",
          data: pgResult.booking,
        },
        201,
        startMs,
        path
      );
    }

    // Acquire synchronous vehicle mutex to prevent race conditions
    if (serverStore.activeBookingLocks.has(vehicleId)) {
      return jsonResponse(
        { message: "Another reservation is currently being processed for this vehicle. Please retry." },
        409,
        startMs,
        path
      );
    }

    serverStore.activeBookingLocks.add(vehicleId);
    try {
      const vehicle = serverStore.vehicles.find((v) => v.id === vehicleId && !v.isDeleted);
      if (!vehicle) {
        return jsonResponse({ message: "Vehicle not found" }, 404, startMs, path);
      }

      const availability = computeVehicleAvailability(vehicleId, start, end);
      if (!availability.available) {
        return jsonResponse(
          { message: `Booking conflict: ${availability.reason}` },
          409,
          startMs,
          path
        );
      }

      // Prevent duplicate submission by same customer
      const duplicate = serverStore.bookings.find(
        (b) =>
          b.customerId === auth.user!.id &&
          b.vehicleId === vehicleId &&
          ["PENDING", "APPROVED", "ACTIVE"].includes(b.status) &&
          start < new Date(b.endDate) &&
          end > new Date(b.startDate)
      );
      if (duplicate) {
        return jsonResponse(
          { message: "You already have an active or pending reservation for these dates." },
          409,
          startMs,
          path
        );
      }

      const diffMs = end.getTime() - start.getTime();
      const totalDays = Math.max(1, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
      const basePrice = totalDays * vehicle.pricing.dailyRate;
      const taxAmount = Math.round(basePrice * 0.18 * 100) / 100;
      const deliveryFee = body.isDelivery ? Number(body.deliveryFee) || 350 : 0;
      const totalAmount = basePrice + taxAmount + vehicle.pricing.securityDeposit + deliveryFee;

      const newBooking: StoreBooking = {
        id: `bk-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        bookingNumber: `RGO-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
        customerId: auth.user!.id,
        vehicleId,
        startDate: start.toISOString(),
        endDate: end.toISOString(),
        totalDays,
        durationType: totalDays >= 30 ? "MONTHLY" : totalDays >= 7 ? "WEEKLY" : "DAILY",
        basePrice,
        securityDeposit: vehicle.pricing.securityDeposit,
        taxAmount,
        discountAmount: 0,
        totalAmount,
        status: "PENDING",
        paymentStatus: "PENDING",
        rejectionReason: null,
        cancellationReason: null,
        pickupLocation:
          pickupLocation ||
          (body.isDelivery ? `Doorstep Delivery: ${body.deliveryAddress || "Home Address"}` : "Agency Headquarters"),
        dropoffLocation: dropoffLocation || pickupLocation || "Agency Headquarters",
        notes: notes || null,
        deliveryFee,
        isDelivery: Boolean(body.isDelivery),
        paymentMethod: body.paymentMethod || "UPI",
        dlNumber: body.dlNumber || undefined,
        whatsappNumber: body.whatsappNumber || undefined,
        gstAmount: taxAmount,
        createdAt: new Date().toISOString(),
        vehicle,
      };

      serverStore.bookings.unshift(newBooking);

      return jsonResponse(
        {
          success: true,
          message: "Booking requested successfully! The agency will review your request shortly.",
          data: {
            ...newBooking,
            customer: sanitizeCustomer(auth.user),
          },
        },
        201,
        startMs,
        path
      );
    } finally {
      serverStore.activeBookingLocks.delete(vehicleId);
    }
  }

  // 9. Add Vehicle: POST /vehicles (Agency Owner or Admin)
  if (path === "vehicles") {
    const auth = await requireRolesAsync(request, ["AGENCY_OWNER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    if (dbGate.usePg) {
      const res = await pgCreateVehicle(auth.user!, body);
      if (res.status >= 400) return jsonResponse({ message: res.message }, res.status, startMs, path);
      return jsonResponse({ success: true, message: "Vehicle added successfully", data: res.data }, 201, startMs, path);
    }

    const agencyId = auth.user!.agency?.id || "ag-001";
    const agencyObj = serverStore.agencies.find((a) => a.id === agencyId);

    const newVehicle: StoreVehicle = {
      id: `veh-${Date.now()}`,
      agencyId,
      vehicleNumber: body.vehicleNumber || `KA-03-${Math.floor(1000 + Math.random() * 9000)}`,
      brand: body.brand,
      model: body.model,
      year: parseInt(body.year, 10) || 2024,
      type: body.type,
      category: body.category,
      fuelType: body.fuelType,
      transmission: body.transmission,
      seatingCapacity: parseInt(body.seatingCapacity, 10) || 4,
      mileage: body.mileage || "18 km/l",
      description: body.description || "",
      features: body.features || ["Air Conditioning", "Bluetooth"],
      status: "AVAILABLE",
      approvalStatus: "PENDING",
      rejectionReason: null,
      isDeleted: false,
      createdAt: new Date().toISOString(),
      pricing: {
        dailyRate: parseFloat(body.pricing?.dailyRate || body.dailyRate || 1500),
        weeklyRate: parseFloat(body.pricing?.weeklyRate || body.weeklyRate || 9000),
        monthlyRate: parseFloat(body.pricing?.monthlyRate || body.monthlyRate || 32000),
        securityDeposit: parseFloat(body.pricing?.securityDeposit || body.securityDeposit || 5000),
        lateFeePerHour: parseFloat(body.pricing?.lateFeePerHour || 250),
        currency: "INR",
      },
      images: body.images?.length
        ? body.images.map((img: any, idx: number) => ({
            id: `img-${Date.now()}-${idx}`,
            url: img.url || img,
            isPrimary: idx === 0,
            caption: null,
          }))
        : [
            {
              id: `img-${Date.now()}-0`,
              url: "https://images.unsplash.com/photo-1549399542-7e3f8b79c341?auto=format&fit=crop&w=1200&q=80",
              isPrimary: true,
              caption: "Front view",
            },
          ],
      agency: agencyObj
        ? {
            id: agencyObj.id,
            name: agencyObj.name,
            city: agencyObj.city,
            state: agencyObj.state,
            contactPhone: agencyObj.contactPhone,
            contactEmail: agencyObj.contactEmail,
          }
        : undefined,
    };

    serverStore.vehicles.unshift(newVehicle);
    return jsonResponse({ success: true, message: "Vehicle added successfully", data: newVehicle }, 201, startMs, path);
  }

  // 10. Maintenance: POST /vehicles/:id/maintenance (Agency Owner of vehicle or Admin)
  if (route[0] === "vehicles" && route[2] === "maintenance") {
    const auth = await requireRolesAsync(request, ["AGENCY_OWNER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    if (dbGate.usePg) {
      const res = await pgCreateMaintenance(route[1], auth.user!, body);
      if (res.status >= 400) return jsonResponse({ message: res.message }, res.status, startMs, path);
      return jsonResponse({ success: true, message: "Vehicle placed in maintenance & dates blocked", data: res.data }, 201, startMs, path);
    }

    const id = route[1];
    const vehicle = serverStore.vehicles.find((v) => v.id === id && !v.isDeleted);
    if (!vehicle) return jsonResponse({ message: "Vehicle not found" }, 404, startMs, path);

    if (auth.user!.role === "AGENCY_OWNER" && vehicle.agencyId !== auth.user!.agency?.id) {
      return jsonResponse({ message: "Forbidden: you can only manage your own agency's vehicles" }, 403, startMs, path);
    }

    vehicle.status = "MAINTENANCE";
    const newBlock = {
      id: `maint-${Date.now()}`,
      vehicleId: id,
      startDate: body.startDate || new Date().toISOString(),
      endDate: body.endDate || new Date(Date.now() + 86400000 * 3).toISOString(),
      reason: body.reason || "Routine vehicle servicing & safety inspection",
      cost: body.cost ? Number(body.cost) : undefined,
      serviceCenter: body.serviceCenter || "Authorized Service Center",
      status: "IN_PROGRESS" as const,
      createdAt: new Date().toISOString(),
    };
    serverStore.maintenanceBlocks.unshift(newBlock);

    serverStore.auditLogs.unshift({
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actorName: `${auth.user!.firstName} ${auth.user!.lastName}`,
      actorRole: auth.user!.role,
      action: "MAINTENANCE_SCHEDULED",
      targetType: "VEHICLE",
      targetId: id,
      details: `Scheduled service for ${vehicle.brand} ${vehicle.model} (${vehicle.vehicleNumber}). Reason: ${newBlock.reason}`,
    });

    return jsonResponse({ success: true, message: "Vehicle placed in maintenance & dates blocked", data: newBlock }, 201, startMs, path);
  }

  // 11. Review: POST /bookings/:id/review (Customer who owns completed booking)
  if (route[0] === "bookings" && route[2] === "review") {
    const auth = await requireRolesAsync(request, ["CUSTOMER"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const res = await pgCreateReview(auth.user!.id, route[1], body);
      if (res.status >= 400) return jsonResponse({ message: res.message }, res.status, startMs, path);
      return jsonResponse({ success: true, message: "Review submitted successfully", data: res.data }, 201, startMs, path);
    }
    const booking = serverStore.bookings.find((b) => b.id === route[1]);
    if (!booking) return jsonResponse({ message: "Booking not found" }, 404, startMs, path);
    if (booking.customerId !== auth.user!.id) {
      return jsonResponse({ message: "Forbidden: cannot review another customer's booking" }, 403, startMs, path);
    }
    return jsonResponse({ success: true, message: "Review submitted successfully" }, 201, startMs, path);
  }

  // 12. Admin Audit Log: POST /admin/audit-logs (Admin only)
  if (path === "admin/audit-logs") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const newLog = await pgCreateAuditLog(auth.user!, body);
      return jsonResponse({ success: true, data: newLog }, 201, startMs, path);
    }

    const newLog = {
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actorName: `${auth.user!.firstName} ${auth.user!.lastName}`,
      actorRole: auth.user!.role,
      action: body.action || "MANUAL_AUDIT_ENTRY",
      targetType: body.targetType || "SYSTEM",
      targetId: body.targetId || "system",
      details: body.details || "Administrative event logged",
    };
    serverStore.auditLogs.unshift(newLog);
    return jsonResponse({ success: true, data: newLog }, 201, startMs, path);
  }

  // 12b. Admin Beta Invitations: POST /admin/beta-invitations
  if (path === "admin/beta-invitations") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (!dbGate.usePg) {
      return jsonResponse({ message: "PostgreSQL required for beta invitations" }, 503, startMs, path);
    }
    const allowed = await checkPgRateLimit(`admin-invite:${auth.user!.id}`, 30, 15 * 60 * 1000);
    if (!allowed) {
      return jsonResponse({ message: "Too many invitation requests. Please try again later." }, 429, startMs, path);
    }
    const res = await pgCreateBetaInvitation(auth.user!, body);
    return jsonResponse(
      { success: res.status === 201, message: res.message, ...(res.data ? { data: res.data } : {}) },
      res.status,
      startMs,
      path
    );
  }

  // 12c. Admin Revoke Beta Invitation: POST /admin/beta-invitations/:id/revoke
  if (route[0] === "admin" && route[1] === "beta-invitations" && route[3] === "revoke" && route.length === 4) {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (!dbGate.usePg) {
      return jsonResponse({ message: "PostgreSQL required for beta invitations" }, 503, startMs, path);
    }
    const res = await pgRevokeBetaInvitation(auth.user!, route[2]);
    return jsonResponse(
      { success: res.status === 200, message: res.message, ...(res.data ? { data: res.data } : {}) },
      res.status,
      startMs,
      path
    );
  }

  // 13. Save Vehicle: POST /customer/saved-vehicles/:vehicleId
  if (route[0] === "customer" && route[1] === "saved-vehicles" && route.length === 3) {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    const vehicleId = route[2];
    if (dbGate.usePg) {
      const data = await pgSaveVehicle(auth.user!.id, vehicleId);
      return jsonResponse({ success: true, data }, 201, startMs, path);
    }
    const vehicle = serverStore.vehicles.find((v) => v.id === vehicleId && !v.isDeleted);
    if (!vehicle) return jsonResponse({ message: "Vehicle not found" }, 404, startMs, path);
    const list = serverStore.savedVehiclesByUser[auth.user!.id] || [];
    if (!list.includes(vehicleId)) {
      serverStore.savedVehiclesByUser[auth.user!.id] = [vehicleId, ...list];
    }
    return jsonResponse({ success: true, data: serverStore.savedVehiclesByUser[auth.user!.id] }, 201, startMs, path);
  }

  return jsonResponse({ message: `Route POST /api/v1/${path} not found` }, 404, startMs, path);
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ route: string[] }> }
) {
  const startMs = Date.now();
  const { route } = await params;
  const path = route.join("/");
  const body = await request.json().catch(() => ({}));
  const dbGate = await ensureDatabaseGate();
  if (dbGate.errorResponse) return dbGate.errorResponse;

  // 0. Update Own Profile: PATCH /auth/me
  if (path === "auth/me") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const updated = await pgUpdateProfile(auth.user!.id, body);
      return jsonResponse({ success: true, message: "Profile updated", data: updated }, 200, startMs, path);
    }
    if (typeof body.firstName === "string" && body.firstName.trim()) {
      auth.user!.firstName = body.firstName.trim();
    }
    if (typeof body.lastName === "string") {
      auth.user!.lastName = body.lastName.trim();
    }
    if (body.phone !== undefined) {
      auth.user!.phone = body.phone ? String(body.phone).trim() : null;
    }
    return jsonResponse({ success: true, message: "Profile updated", data: sanitizeUserPublic(auth.user!) }, 200, startMs, path);
  }

  // 1. Handover Check-In: PATCH /bookings/:id/handover (Agency Owner of vehicle or Admin)
  if (route[0] === "bookings" && route[2] === "handover") {
    const auth = await requireRolesAsync(request, ["AGENCY_OWNER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    if (dbGate.usePg) {
      const res = await pgHandoverBooking(route[1], auth.user!, body);
      if (res.status >= 400) return jsonResponse({ message: res.message }, res.status, startMs, path);
      return jsonResponse({ success: true, message: "Vehicle handover check-in completed. Rental is now ACTIVE.", data: res.data }, 200, startMs, path);
    }

    const bookingId = route[1];
    const booking = serverStore.bookings.find((b) => b.id === bookingId);
    if (!booking) return jsonResponse({ message: "Booking not found" }, 404, startMs, path);

    const vehicle = serverStore.vehicles.find((v) => v.id === booking.vehicleId);
    if (auth.user!.role === "AGENCY_OWNER" && vehicle?.agencyId !== auth.user!.agency?.id) {
      return jsonResponse({ message: "Forbidden: booking belongs to another agency" }, 403, startMs, path);
    }

    booking.status = "ACTIVE";
    booking.handover = {
      odometerKm: Number(body.odometerKm) || 12000,
      fuelPercent: Number(body.fuelPercent) || 100,
      otpVerified: true,
      handedOverAt: new Date().toISOString(),
      notes: body.notes || "Vehicle handed over to customer in clean condition.",
      dlVerified: body.dlVerified !== undefined ? !!body.dlVerified : true,
    };

    serverStore.auditLogs.unshift({
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actorName: `${auth.user!.firstName} ${auth.user!.lastName}`,
      actorRole: auth.user!.role,
      action: "HANDOVER_COMPLETED",
      targetType: "BOOKING",
      targetId: booking.id,
      details: `Vehicle handed over for booking #${booking.bookingNumber}. Start Odometer: ${booking.handover.odometerKm} km, Fuel: ${booking.handover.fuelPercent}%.`,
    });

    return jsonResponse(
      {
        success: true,
        message: "Handover check-in completed! Rental is now ACTIVE.",
        data: {
          ...booking,
          customer: sanitizeCustomer(serverStore.users.find((u) => u.id === booking.customerId)),
        },
      },
      200,
      startMs,
      path
    );
  }

  // 2. Return Inspection & Settlement: PATCH /bookings/:id/return (Agency Owner of vehicle or Admin)
  if (route[0] === "bookings" && route[2] === "return") {
    const auth = await requireRolesAsync(request, ["AGENCY_OWNER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    if (dbGate.usePg) {
      const res = await pgReturnBooking(route[1], auth.user!, body);
      if (res.status >= 400) return jsonResponse({ message: res.message }, res.status, startMs, path);
      return jsonResponse({ success: true, message: "Return completed and deposit settlement recorded! Vehicle is now AVAILABLE.", data: res.data }, 200, startMs, path);
    }

    const bookingId = route[1];
    const booking = serverStore.bookings.find((b) => b.id === bookingId);
    if (!booking) return jsonResponse({ message: "Booking not found" }, 404, startMs, path);

    const vehicle = serverStore.vehicles.find((v) => v.id === booking.vehicleId);
    if (auth.user!.role === "AGENCY_OWNER" && vehicle?.agencyId !== auth.user!.agency?.id) {
      return jsonResponse({ message: "Forbidden: booking belongs to another agency" }, 403, startMs, path);
    }

    booking.status = "COMPLETED";
    const fuelPenalty = Number(body.fuelPenaltyFee) || 0;
    const damageFee = Number(body.damageFee) || 0;
    const lateFee = Number(body.lateFee) || 0;
    const netDepositRefund = Math.max(0, booking.securityDeposit - fuelPenalty - damageFee - lateFee);

    booking.returnInspection = {
      odometerKm: Number(body.odometerKm) || (booking.handover?.odometerKm ? booking.handover.odometerKm + 180 : 12180),
      fuelPercent: Number(body.fuelPercent) || 100,
      returnedAt: new Date().toISOString(),
      fuelPenaltyFee: fuelPenalty,
      damageFee,
      lateFee,
      depositRefunded: body.depositRefunded !== undefined ? Number(body.depositRefunded) : netDepositRefund,
      notes: body.notes || "Vehicle inspection cleared. Security deposit release processed.",
    };

    if (vehicle) {
      vehicle.status = "AVAILABLE";
    }

    serverStore.auditLogs.unshift({
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actorName: `${auth.user!.firstName} ${auth.user!.lastName}`,
      actorRole: auth.user!.role,
      action: "RETURN_COMPLETED_DEPOSIT_SETTLED",
      targetType: "BOOKING",
      targetId: booking.id,
      details: `Return inspected for #${booking.bookingNumber}. Return Odometer: ${booking.returnInspection.odometerKm} km. Security deposit refund of ₹${booking.returnInspection.depositRefunded} initiated.`,
    });

    return jsonResponse(
      {
        success: true,
        message: "Return completed and deposit settlement recorded! Vehicle is now AVAILABLE.",
        data: {
          ...booking,
          customer: sanitizeCustomer(serverStore.users.find((u) => u.id === booking.customerId)),
        },
      },
      200,
      startMs,
      path
    );
  }

  // 3. Admin Dispute Override: PATCH /admin/bookings/:id/override (Admin only)
  if (route[0] === "admin" && route[1] === "bookings" && route[3] === "override") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    const bookingId = route[2];
    if (dbGate.usePg) {
      const updated = await pgOverrideBooking(bookingId, auth.user!, body);
      if (!updated) return jsonResponse({ message: "Booking not found" }, 404, startMs, path);
      return jsonResponse({ success: true, message: "Booking overridden by Admin", data: updated }, 200, startMs, path);
    }
    const booking = serverStore.bookings.find((b) => b.id === bookingId);
    if (!booking) return jsonResponse({ message: "Booking not found" }, 404, startMs, path);

    const oldStatus = booking.status;
    booking.status = body.status || booking.status;
    if (body.paymentStatus) booking.paymentStatus = body.paymentStatus;

    serverStore.auditLogs.unshift({
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actorName: `${auth.user!.firstName} ${auth.user!.lastName}`,
      actorRole: auth.user!.role,
      action: "BOOKING_STATUS_OVERRIDE",
      targetType: "BOOKING",
      targetId: booking.id,
      details: `Status forced from ${oldStatus} to ${booking.status}. Reason: ${body.reason || "Dispute mediation resolution"}`,
    });

    return jsonResponse(
      {
        success: true,
        message: `Booking #${booking.bookingNumber} overridden to ${booking.status}`,
        data: booking,
      },
      200,
      startMs,
      path
    );
  }

  // 4. Update Booking Status: PATCH /bookings/:id/status (RBAC + Ownership)
  if (route[0] === "bookings" && route[2] === "status") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    const bookingId = route[1];
    if (dbGate.usePg) {
      const res = await pgUpdateBookingStatus(bookingId, auth.user!, body.status, body.reason || body.rejectionReason || body.cancellationReason);
      if (res.status >= 400) return jsonResponse({ message: res.message }, res.status, startMs, path);
      return jsonResponse({ success: true, message: `Booking status updated to ${body.status}`, data: res.data }, 200, startMs, path);
    }
    const booking = serverStore.bookings.find((b) => b.id === bookingId);
    if (!booking) return jsonResponse({ message: "Booking not found" }, 404, startMs, path);

    const vehicle = serverStore.vehicles.find((v) => v.id === booking.vehicleId);
    const user = auth.user!;

    if (user.role === "CUSTOMER") {
      if (booking.customerId !== user.id) {
        return jsonResponse({ message: "Forbidden: cannot modify another user's booking" }, 403, startMs, path);
      }
      if (body.status !== "CANCELLED") {
        return jsonResponse({ message: "Forbidden: customers can only cancel their own bookings" }, 403, startMs, path);
      }
    } else if (user.role === "AGENCY_OWNER") {
      if (vehicle?.agencyId !== user.agency?.id) {
        return jsonResponse({ message: "Forbidden: booking does not belong to your agency" }, 403, startMs, path);
      }
    }

    const allowedTransitions = VALID_STATUS_TRANSITIONS[booking.status] || [];
    if (!allowedTransitions.includes(body.status)) {
      return jsonResponse(
        {
          message: `Invalid status transition from ${booking.status} to ${body.status}. Allowed next states: ${allowedTransitions.join(", ") || "none"}`,
        },
        400,
        startMs,
        path
      );
    }

    if (body.status === "REJECTED" && !body.reason && !body.rejectionReason) {
      return jsonResponse({ message: "A rejection reason is required when declining a booking request" }, 400, startMs, path);
    }

    const previousStatus = booking.status;
    booking.status = body.status;
    if (body.reason || body.rejectionReason) booking.rejectionReason = body.reason || body.rejectionReason;
    if (body.reason || body.cancellationReason) booking.cancellationReason = body.reason || body.cancellationReason;

    serverStore.auditLogs.unshift({
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actorName: `${user.firstName} ${user.lastName}`,
      actorRole: user.role,
      action: `BOOKING_${body.status}`,
      targetType: "BOOKING",
      targetId: booking.id,
      details: `Booking #${booking.bookingNumber} transitioned from ${previousStatus} to ${body.status}${body.reason ? `. Reason: ${body.reason}` : ""}`,
    });

    return jsonResponse(
      {
        success: true,
        message: `Booking status updated to ${body.status}`,
        data: {
          ...booking,
          customer: sanitizeCustomer(serverStore.users.find((u) => u.id === booking.customerId)),
        },
      },
      200,
      startMs,
      path
    );
  }

  // 5. Admin User Status: PATCH /admin/users/:id/status (Admin only)
  if (route[0] === "admin" && route[1] === "users" && route[3] === "status") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    const userId = route[2];
    if (dbGate.usePg) {
      const updated = await pgToggleUserStatus(userId, auth.user!, body.isActive);
      if (!updated) return jsonResponse({ message: "User not found" }, 404, startMs, path);
      return jsonResponse({ success: true, message: "User status updated", data: updated }, 200, startMs, path);
    }
    const targetUser = serverStore.users.find((u) => u.id === userId);
    if (!targetUser) return jsonResponse({ message: "User not found" }, 404, startMs, path);
    targetUser.isActive = body.isActive !== undefined ? body.isActive : !targetUser.isActive;

    serverStore.auditLogs.unshift({
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actorName: `${auth.user!.firstName} ${auth.user!.lastName}`,
      actorRole: auth.user!.role,
      action: targetUser.isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED",
      targetType: "USER",
      targetId: targetUser.id,
      details: `User account ${targetUser.email} (${targetUser.firstName} ${targetUser.lastName}) was ${targetUser.isActive ? "activated" : "deactivated"}`,
    });

    return jsonResponse({ success: true, message: "User status updated", data: sanitizeUserPublic(targetUser) }, 200, startMs, path);
  }

  // 6. Admin Agency Approval: PATCH /admin/agencies/:id/approval (Admin only)
  if (route[0] === "admin" && route[1] === "agencies" && route[3] === "approval") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    const agencyId = route[2];
    if (dbGate.usePg) {
      const updated = await pgToggleAgencyApproval(agencyId, auth.user!, body.isApproved);
      if (!updated) return jsonResponse({ message: "Agency not found" }, 404, startMs, path);
      return jsonResponse({ success: true, message: "Agency approval updated", data: updated }, 200, startMs, path);
    }
    const agency = serverStore.agencies.find((a) => a.id === agencyId);
    if (!agency) return jsonResponse({ message: "Agency not found" }, 404, startMs, path);
    agency.isApproved = body.isApproved;

    serverStore.auditLogs.unshift({
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actorName: `${auth.user!.firstName} ${auth.user!.lastName}`,
      actorRole: auth.user!.role,
      action: agency.isApproved ? "AGENCY_VERIFIED" : "AGENCY_SUSPENDED",
      targetType: "AGENCY",
      targetId: agency.id,
      details: `Agency ${agency.name} (${agency.city}) was ${agency.isApproved ? "verified and approved" : "suspended"}`,
    });

    return jsonResponse({ success: true, message: "Agency approval updated", data: agency }, 200, startMs, path);
  }

  // 7. Vehicle Approval: PATCH /vehicles/:id/approval (Admin only)
  if (route[0] === "vehicles" && route[2] === "approval") {
    const auth = await requireRolesAsync(request, ["ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    const vehicleId = route[1];
    if (dbGate.usePg) {
      const res = await pgApproveVehicle(vehicleId, auth.user!, body);
      if (res.status >= 400) return jsonResponse({ message: res.message }, res.status, startMs, path);
      return jsonResponse({ success: true, message: "Vehicle approval status updated", data: res.data }, 200, startMs, path);
    }
    const vehicle = serverStore.vehicles.find((v) => v.id === vehicleId);
    if (!vehicle) return jsonResponse({ message: "Vehicle not found" }, 404, startMs, path);
    vehicle.approvalStatus = body.approvalStatus || (body.isApproved ? "APPROVED" : "REJECTED");
    if (body.rejectionReason) vehicle.rejectionReason = body.rejectionReason;

    serverStore.auditLogs.unshift({
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actorName: `${auth.user!.firstName} ${auth.user!.lastName}`,
      actorRole: auth.user!.role,
      action: vehicle.approvalStatus === "APPROVED" ? "VEHICLE_APPROVED" : "VEHICLE_REJECTED",
      targetType: "VEHICLE",
      targetId: vehicle.id,
      details: `Listing for ${vehicle.brand} ${vehicle.model} was ${vehicle.approvalStatus.toLowerCase()}${body.rejectionReason ? `. Feedback: ${body.rejectionReason}` : ""}`,
    });

    return jsonResponse({ success: true, message: "Vehicle approval status updated", data: vehicle }, 200, startMs, path);
  }

  // 8. Vehicle Status: PATCH /vehicles/:id/status (Agency Owner of vehicle or Admin)
  if (route[0] === "vehicles" && route[2] === "status") {
    const auth = await requireRolesAsync(request, ["AGENCY_OWNER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    const vehicleId = route[1];
    if (dbGate.usePg) {
      const res = await pgUpdateVehicleStatus(vehicleId, auth.user!, body.status);
      if (res.status >= 400) return jsonResponse({ message: res.message }, res.status, startMs, path);
      return jsonResponse({ success: true, message: "Vehicle status updated", data: res.data }, 200, startMs, path);
    }
    const vehicle = serverStore.vehicles.find((v) => v.id === vehicleId && !v.isDeleted);
    if (!vehicle) return jsonResponse({ message: "Vehicle not found" }, 404, startMs, path);

    if (auth.user!.role === "AGENCY_OWNER" && vehicle.agencyId !== auth.user!.agency?.id) {
      return jsonResponse({ message: "Forbidden: cannot modify another agency's vehicle" }, 403, startMs, path);
    }

    vehicle.status = body.status;
    return jsonResponse({ success: true, message: "Vehicle status updated", data: vehicle }, 200, startMs, path);
  }

  // 0b. Mark Notification Read: PATCH /notifications/:id/read
  if (route[0] === "notifications" && route[2] === "read") {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const notif = await pgMarkNotificationRead(auth.user!.id, route[1]);
      if (!notif) return jsonResponse({ message: "Notification not found" }, 404, startMs, path);
      return jsonResponse({ success: true, data: notif }, 200, startMs, path);
    }
    const notif = serverStore.notifications.find(
      (n) => n.id === route[1] && n.userId === auth.user!.id
    );
    if (!notif) return jsonResponse({ message: "Notification not found" }, 404, startMs, path);
    notif.isRead = true;
    return jsonResponse({ success: true, data: notif }, 200, startMs, path);
  }

  return jsonResponse({ message: `Route PATCH /api/v1/${path} not found` }, 404, startMs, path);
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ route: string[] }> }
) {
  const startMs = Date.now();
  const { route } = await params;
  const path = route.join("/");
  const dbGate = await ensureDatabaseGate();
  if (dbGate.errorResponse) return dbGate.errorResponse;

  // 0. Revoke Specific Session: DELETE /auth/sessions/:id
  if (route[0] === "auth" && route[1] === "sessions" && route.length === 3) {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    if (dbGate.usePg) {
      const ok = await pgRevokeSession(auth.user!.id, route[2]);
      if (!ok) return jsonResponse({ message: "Session not found" }, 404, startMs, path);
      return jsonResponse({ success: true, message: "Session revoked" }, 200, startMs, path);
    }
    const sess = serverStore.sessions.find(
      (s) => s.id === route[2] && s.userId === auth.user!.id
    );
    if (!sess) return jsonResponse({ message: "Session not found" }, 404, startMs, path);
    sess.revokedAt = new Date().toISOString();
    return jsonResponse({ success: true, message: "Session revoked" }, 200, startMs, path);
  }

  // 1. Remove Maintenance Block: DELETE /vehicles/:id/maintenance/:blockId
  if (route[0] === "vehicles" && route[2] === "maintenance" && route.length >= 4) {
    const auth = await requireRolesAsync(request, ["AGENCY_OWNER", "ADMIN"], dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;

    const vehicleId = route[1];
    const blockId = route[3];
    if (dbGate.usePg) {
      const res = await pgDeleteMaintenance(vehicleId, blockId, auth.user!);
      if (res.status >= 400) return jsonResponse({ message: res.message }, res.status, startMs, path);
      return jsonResponse({ success: true, message: "Maintenance block removed and vehicle restored to AVAILABLE" }, 200, startMs, path);
    }

    const vehicle = serverStore.vehicles.find((v) => v.id === vehicleId);
    if (auth.user!.role === "AGENCY_OWNER" && vehicle?.agencyId !== auth.user!.agency?.id) {
      return jsonResponse({ message: "Forbidden: cannot modify another agency's maintenance" }, 403, startMs, path);
    }

    const idx = serverStore.maintenanceBlocks.findIndex((m) => m.id === blockId);
    if (idx !== -1) {
      serverStore.maintenanceBlocks.splice(idx, 1);
    }

    const remaining = serverStore.maintenanceBlocks.filter((m) => m.vehicleId === vehicleId);
    if (vehicle && remaining.length === 0) {
      vehicle.status = "AVAILABLE";
    }

    serverStore.auditLogs.unshift({
      id: `log-${Date.now()}`,
      timestamp: new Date().toISOString(),
      actorName: `${auth.user!.firstName} ${auth.user!.lastName}`,
      actorRole: auth.user!.role,
      action: "MAINTENANCE_COMPLETED_EARLY",
      targetType: "VEHICLE",
      targetId: vehicleId,
      details: `Maintenance block ${blockId} cleared early. Vehicle status restored to AVAILABLE.`,
    });

    return jsonResponse({ success: true, message: "Maintenance block removed and vehicle restored to AVAILABLE" }, 200, startMs, path);
  }

  // 2. Unsave Vehicle: DELETE /customer/saved-vehicles/:vehicleId
  if (route[0] === "customer" && route[1] === "saved-vehicles" && route.length === 3) {
    const auth = await authenticateRequestAsync(request, dbGate.usePg);
    if (auth.errorResponse) return auth.errorResponse;
    const vehicleId = route[2];
    if (dbGate.usePg) {
      const data = await pgUnsaveVehicle(auth.user!.id, vehicleId);
      return jsonResponse({ success: true, data }, 200, startMs, path);
    }
    const list = serverStore.savedVehiclesByUser[auth.user!.id] || [];
    serverStore.savedVehiclesByUser[auth.user!.id] = list.filter((id) => id !== vehicleId);
    return jsonResponse({ success: true, data: serverStore.savedVehiclesByUser[auth.user!.id] }, 200, startMs, path);
  }

  return jsonResponse({ message: `Route DELETE /api/v1/${path} not found` }, 404, startMs, path);
}
