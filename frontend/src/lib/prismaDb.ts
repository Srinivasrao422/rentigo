import { NextResponse } from "next/server";
import { getPrismaClient, checkDatabaseReady } from "./prisma";

export async function ensureDatabaseGate(): Promise<{
  usePg: boolean;
  errorResponse?: NextResponse;
}> {
  const hasDbUrl = Boolean(process.env.DATABASE_URL);
  const mustRequireDb = process.env.VERCEL === "1" || process.env.REQUIRE_POSTGRES === "true";

  if (mustRequireDb && !hasDbUrl) {
    return {
      usePg: false,
      errorResponse: NextResponse.json(
        {
          success: false,
          message: "PostgreSQL database is not configured (DATABASE_URL missing in production).",
        },
        { status: 503 }
      ),
    };
  }

  if (hasDbUrl) {
    const status = await checkDatabaseReady();
    if (!status.connected) {
      return {
        usePg: false,
        errorResponse: NextResponse.json(
          {
            success: false,
            message: "PostgreSQL database is currently unavailable.",
          },
          { status: 503 }
        ),
      };
    }
    return { usePg: true };
  }

  return { usePg: false };
}

export async function pgGetVehicles(searchParams: URLSearchParams) {
  const prisma = getPrismaClient()!;
  const where: any = {
    isDeleted: false,
    approvalStatus: "APPROVED",
    agency: { isApproved: true },
  };

  const type = searchParams.get("type");
  if (type) where.type = type;
  const category = searchParams.get("category");
  if (category) where.category = category;
  const fuelType = searchParams.get("fuelType");
  if (fuelType) where.fuelType = fuelType;
  const transmission = searchParams.get("transmission");
  if (transmission) where.transmission = transmission;
  const seatingCapacity = searchParams.get("seatingCapacity");
  if (seatingCapacity && !Number.isNaN(parseInt(seatingCapacity, 10))) {
    where.seatingCapacity = { gte: parseInt(seatingCapacity, 10) };
  }
  const city = searchParams.get("city");
  if (city) {
    where.agency = { ...where.agency, city: { contains: city, mode: "insensitive" } };
  }
  const search = searchParams.get("search");
  if (search) {
    where.OR = [
      { brand: { contains: search, mode: "insensitive" } },
      { model: { contains: search, mode: "insensitive" } },
      { description: { contains: search, mode: "insensitive" } },
    ];
  }

  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const limit = Math.max(1, Math.min(50, parseInt(searchParams.get("limit") || "12", 10) || 12));

  const [total, data] = await Promise.all([
    prisma.vehicle.count({ where }),
    prisma.vehicle.findMany({
      where,
      include: {
        pricing: true,
        images: true,
        agency: {
          select: {
            id: true,
            name: true,
            city: true,
            state: true,
            contactPhone: true,
            contactEmail: true,
          },
        },
        reviews: { select: { rating: true } },
      },
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: "desc" },
    }),
  ]);

  return {
    success: true,
    count: data.length,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    data,
  };
}

export async function pgGetVehicleById(id: string) {
  const prisma = getPrismaClient()!;
  const vehicle = await prisma.vehicle.findFirst({
    where: { id, isDeleted: false },
    include: {
      pricing: true,
      images: true,
      agency: true,
      reviews: {
        include: {
          customer: { select: { firstName: true, lastName: true, avatarUrl: true } },
        },
      },
      bookings: {
        where: { status: { in: ["PENDING", "APPROVED", "ACTIVE"] } },
        select: { startDate: true, endDate: true, status: true },
      },
      maintenanceBlocks: {
        where: { status: { in: ["SCHEDULED", "IN_PROGRESS"] } },
        select: { startDate: true, endDate: true, reason: true },
      },
    },
  });
  if (!vehicle) return null;
  const { bookings, maintenanceBlocks, ...rest } = vehicle;
  return { ...rest, bookedRanges: bookings, maintenanceRanges: maintenanceBlocks };
}

const SAFE_CUSTOMER_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  avatarUrl: true,
};

export async function pgGetCustomerBookings(userId: string, isAdmin: boolean) {
  const prisma = getPrismaClient()!;
  return prisma.booking.findMany({
    where: isAdmin ? undefined : { customerId: userId },
    include: {
      vehicle: { include: { pricing: true, images: true, agency: true } },
      review: true,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function pgGetAgencyBookings(agencyId: string | undefined, isAdmin: boolean) {
  const prisma = getPrismaClient()!;
  return prisma.booking.findMany({
    where: isAdmin ? undefined : { vehicle: { agencyId: agencyId || "__none__" } },
    include: {
      vehicle: { include: { pricing: true, images: true, agency: true } },
      customer: { select: SAFE_CUSTOMER_SELECT },
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function pgGetAllBookings() {
  const prisma = getPrismaClient()!;
  return prisma.booking.findMany({
    include: {
      vehicle: { include: { pricing: true, images: true, agency: true } },
      customer: { select: SAFE_CUSTOMER_SELECT },
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function pgCreateBooking(customerId: string, body: any) {
  const prisma = getPrismaClient()!;
  const start = new Date(body.startDate);
  const end = new Date(body.endDate);

  try {
    return await prisma.$transaction(
      async (tx) => {
      const vehicle = await tx.vehicle.findUnique({
        where: { id: body.vehicleId },
        include: { pricing: true, agency: true },
      });

      if (!vehicle || vehicle.isDeleted) {
        return { error: "Vehicle not found", status: 404 };
      }
      if (vehicle.status !== "AVAILABLE") {
        return { error: `Vehicle is unavailable (status: ${vehicle.status})`, status: 409 };
      }
      if (vehicle.approvalStatus !== "APPROVED" || !vehicle.agency?.isApproved) {
        return { error: "Vehicle or agency is not approved for booking", status: 409 };
      }
      if (!vehicle.pricing) {
        return { error: "Vehicle pricing is not configured", status: 400 };
      }

      const overlap = await tx.booking.findFirst({
        where: {
          vehicleId: body.vehicleId,
          status: { in: ["PENDING", "APPROVED", "ACTIVE"] },
          AND: [{ startDate: { lt: end } }, { endDate: { gt: start } }],
        },
      });
      if (overlap) {
        return { error: "Booking conflict: vehicle is already reserved for these dates", status: 409 };
      }

      const maint = await tx.maintenanceBlock.findFirst({
        where: {
          vehicleId: body.vehicleId,
          status: { in: ["SCHEDULED", "IN_PROGRESS"] },
          AND: [{ startDate: { lt: end } }, { endDate: { gt: start } }],
        },
      });
      if (maint) {
        return { error: `Scheduled maintenance: ${maint.reason}`, status: 409 };
      }

      const totalDays = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)));
      const dailyRate = Number(vehicle.pricing.dailyRate);
      const basePrice = totalDays * dailyRate;
      const taxAmount = Math.round(basePrice * 0.18 * 100) / 100;
      const securityDeposit = Number(vehicle.pricing.securityDeposit);
      const deliveryFee = body.isDelivery ? Number(body.deliveryFee) || 350 : 0;
      const totalAmount = basePrice + taxAmount + securityDeposit + deliveryFee;

      const booking = await tx.booking.create({
        data: {
          bookingNumber: `RGO-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
          customerId,
          vehicleId: body.vehicleId,
          startDate: start,
          endDate: end,
          totalDays,
          durationType: totalDays >= 30 ? "MONTHLY" : totalDays >= 7 ? "WEEKLY" : "DAILY",
          basePrice,
          securityDeposit,
          taxAmount,
          discountAmount: 0,
          totalAmount,
          status: "PENDING",
          paymentStatus: "PENDING",
          pickupLocation: body.pickupLocation || "Agency Headquarters",
          dropoffLocation: body.dropoffLocation || body.pickupLocation || "Agency Headquarters",
          notes: body.notes || null,
          deliveryFee,
          isDelivery: Boolean(body.isDelivery),
          paymentMethod: body.paymentMethod || "UPI",
          dlNumber: body.dlNumber || null,
          whatsappNumber: body.whatsappNumber || null,
          gstAmount: taxAmount,
        },
        include: {
          vehicle: { include: { pricing: true, images: true, agency: true } },
          customer: { select: SAFE_CUSTOMER_SELECT },
        },
      });

      return { booking };
      },
      { isolationLevel: "Serializable", maxWait: 10000, timeout: 15000 }
    );
  } catch (err: any) {
    if (err?.code === "P2034" || err?.message?.includes("could not serialize")) {
      return {
        error: "Booking conflict: vehicle was just reserved by another customer. Please retry.",
        status: 409,
      };
    }
    throw err;
  }
}

export async function pgGetSavedVehicles(userId: string) {
  const prisma = getPrismaClient()!;
  const rows = await prisma.savedVehicle.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
  });
  const ids = rows.map((r) => r.vehicleId);
  if (ids.length === 0) return [];
  return prisma.vehicle.findMany({
    where: { id: { in: ids }, isDeleted: false },
    include: { pricing: true, images: true, agency: true },
  });
}

export async function pgSaveVehicle(userId: string, vehicleId: string) {
  const prisma = getPrismaClient()!;
  await prisma.savedVehicle.upsert({
    where: { userId_vehicleId: { userId, vehicleId } },
    update: {},
    create: { userId, vehicleId },
  });
  const rows = await prisma.savedVehicle.findMany({ where: { userId } });
  return rows.map((r) => r.vehicleId);
}

export async function pgUnsaveVehicle(userId: string, vehicleId: string) {
  const prisma = getPrismaClient()!;
  await prisma.savedVehicle.deleteMany({ where: { userId, vehicleId } });
  const rows = await prisma.savedVehicle.findMany({ where: { userId } });
  return rows.map((r) => r.vehicleId);
}

export async function pgGetNotifications(userId: string) {
  const prisma = getPrismaClient()!;
  return prisma.notification.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
}

export async function pgMarkNotificationRead(userId: string, id: string) {
  const prisma = getPrismaClient()!;
  const existing = await prisma.notification.findFirst({ where: { id, userId } });
  if (!existing) return null;
  return prisma.notification.update({
    where: { id },
    data: { isRead: true },
  });
}

export async function pgGetAdminAnalytics() {
  const prisma = getPrismaClient()!;
  const [users, agencies, vehicles, bookings] = await Promise.all([
    prisma.user.findMany({ select: { id: true, role: true, isActive: true } }),
    prisma.agency.findMany({ select: { id: true, name: true, city: true, isApproved: true } }),
    prisma.vehicle.findMany({ where: { isDeleted: false }, include: { agency: { select: { city: true } } } }),
    prisma.booking.findMany({ include: { vehicle: { include: { agency: true } } } }),
  ]);

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  let totalRevenue = 0;
  let monthlyRevenue = 0;
  let twoWheelerRevenue = 0;
  let fourWheelerRevenue = 0;

  const agencyMap = new Map<string, { agencyId: string; agencyName: string; city: string; bookingsCount: number; revenue: number }>();
  for (const ag of agencies) {
    agencyMap.set(ag.id, { agencyId: ag.id, agencyName: ag.name, city: ag.city, bookingsCount: 0, revenue: 0 });
  }
  const cityMap = new Map<string, { city: string; bookingsCount: number; revenue: number }>();

  for (const b of bookings) {
    const city = b.vehicle?.agency?.city || "Other";
    if (!cityMap.has(city)) cityMap.set(city, { city, bookingsCount: 0, revenue: 0 });
    cityMap.get(city)!.bookingsCount += 1;
    if (b.vehicle?.agencyId && agencyMap.has(b.vehicle.agencyId)) {
      agencyMap.get(b.vehicle.agencyId)!.bookingsCount += 1;
    }
    if (["ACTIVE", "COMPLETED"].includes(b.status)) {
      const amt = Number(b.totalAmount);
      totalRevenue += amt;
      if (b.createdAt >= monthStart) monthlyRevenue += amt;
      if (b.vehicle?.type === "TWO_WHEELER") twoWheelerRevenue += amt;
      else fourWheelerRevenue += amt;
      cityMap.get(city)!.revenue += amt;
      if (b.vehicle?.agencyId && agencyMap.has(b.vehicle.agencyId)) {
        agencyMap.get(b.vehicle.agencyId)!.revenue += amt;
      }
    }
  }

  const rentedVehicles = new Set(bookings.filter((b) => b.status === "ACTIVE").map((b) => b.vehicleId)).size;
  const approvedOrActive = bookings.filter((b) => ["APPROVED", "ACTIVE", "COMPLETED"].includes(b.status)).length;

  return {
    overview: {
      totalUsers: users.length,
      totalCustomers: users.filter((u) => u.role === "CUSTOMER").length,
      totalAgencies: agencies.length,
      approvedAgencies: agencies.filter((a) => a.isApproved).length,
      totalVehicles: vehicles.length,
      availableVehicles: vehicles.filter((v) => v.status === "AVAILABLE" && v.approvalStatus === "APPROVED").length,
      rentedVehicles,
      maintenanceVehicles: vehicles.filter((v) => v.status === "MAINTENANCE").length,
      totalBookings: bookings.length,
      activeBookings: bookings.filter((b) => b.status === "ACTIVE").length,
      completedBookings: bookings.filter((b) => b.status === "COMPLETED").length,
      cancelledBookings: bookings.filter((b) => b.status === "CANCELLED").length,
      pendingBookings: bookings.filter((b) => b.status === "PENDING").length,
      totalRevenue: Math.round(totalRevenue * 100) / 100,
      monthlyRevenue: Math.round(monthlyRevenue * 100) / 100,
      pendingVehicleApprovals: vehicles.filter((v) => v.approvalStatus === "PENDING").length,
    },
    kpis: {
      utilizationRate: vehicles.length > 0 ? Math.round((rentedVehicles / vehicles.length) * 100) : 0,
      conversionRate: bookings.length > 0 ? Math.round((approvedOrActive / bookings.length) * 100) : 0,
      conversionFormula: "(Approved + Active + Completed Bookings) / Total Bookings",
      conflictRate: 0,
      conflictCount: 0,
      monthlyActiveUsers: users.filter((u) => u.isActive).length,
    },
    revenueBreakdown: {
      twoWheelerRevenue: Math.round(twoWheelerRevenue * 100) / 100,
      fourWheelerRevenue: Math.round(fourWheelerRevenue * 100) / 100,
    },
    revenueByLocation: Array.from(cityMap.values()).map((c) => ({
      ...c,
      revenue: Math.round(c.revenue * 100) / 100,
      fleetSharePercent:
        vehicles.length > 0
          ? Math.round((vehicles.filter((v) => (v.agency?.city || "Other") === c.city).length / vehicles.length) * 100)
          : 0,
    })),
    revenueByAgency: Array.from(agencyMap.values()).map((a) => ({
      ...a,
      revenue: Math.round(a.revenue * 100) / 100,
    })),
    metadata: {
      reportingPeriod: "All-Time to Date",
      lastRefreshedAt: new Date().toISOString(),
    },
  };
}

const VALID_TRANSITIONS: Record<string, string[]> = {
  PENDING: ["APPROVED", "REJECTED", "CANCELLED"],
  APPROVED: ["ACTIVE", "CANCELLED"],
  ACTIVE: ["COMPLETED"],
  REJECTED: [],
  CANCELLED: [],
  COMPLETED: [],
};

export async function pgUpdateBookingStatus(bookingId: string, user: any, status: string, reason?: string) {
  const prisma = getPrismaClient()!;
  return prisma.$transaction(async (tx) => {
    const booking = await tx.booking.findUnique({
      where: { id: bookingId },
      include: { vehicle: true },
    });
    if (!booking) return { status: 404, message: "Booking not found" };

    if (user.role === "CUSTOMER") {
      if (booking.customerId !== user.id) return { status: 403, message: "Forbidden: cannot modify another user's booking" };
      if (status !== "CANCELLED") return { status: 403, message: "Forbidden: customers can only cancel their own bookings" };
    } else if (user.role === "AGENCY_OWNER") {
      if (booking.vehicle.agencyId !== user.agency?.id) return { status: 403, message: "Forbidden: booking belongs to another agency" };
    }

    const allowed = VALID_TRANSITIONS[booking.status] || [];
    if (!allowed.includes(status)) {
      return { status: 400, message: `Invalid status transition from ${booking.status} to ${status}` };
    }
    if (status === "REJECTED" && !reason) {
      return { status: 400, message: "A rejection reason is required when declining a booking request" };
    }

    const updated = await tx.booking.update({
      where: { id: bookingId },
      data: {
        status: status as any,
        ...(status === "REJECTED" && reason ? { rejectionReason: reason } : {}),
        ...(status === "CANCELLED" && reason ? { cancellationReason: reason } : {}),
      },
      include: { vehicle: true, customer: { select: SAFE_CUSTOMER_SELECT } },
    });

    await tx.auditLog.create({
      data: {
        userId: user.id,
        action: `BOOKING_${status}`,
        entity: "BOOKING",
        entityId: bookingId,
        details: { bookingNumber: booking.bookingNumber, from: booking.status, to: status, reason },
      },
    });

    return { status: 200, data: updated };
  });
}

export async function pgHandoverBooking(bookingId: string, user: any, body: any) {
  const prisma = getPrismaClient()!;
  return prisma.$transaction(async (tx) => {
    const booking = await tx.booking.findUnique({ where: { id: bookingId }, include: { vehicle: true } });
    if (!booking) return { status: 404, message: "Booking not found" };
    if (user.role === "AGENCY_OWNER" && booking.vehicle.agencyId !== user.agency?.id) {
      return { status: 403, message: "Forbidden: booking belongs to another agency" };
    }
    if (booking.status !== "APPROVED") {
      return { status: 400, message: `Booking must be APPROVED before handover (current: ${booking.status})` };
    }

    const handoverData = {
      odometerKm: Number(body.odometerKm) || 12000,
      fuelPercent: Number(body.fuelPercent) || 100,
      otpVerified: true,
      handedOverAt: new Date().toISOString(),
      notes: body.notes || "Vehicle handed over in clean condition.",
      dlVerified: body.dlVerified !== undefined ? Boolean(body.dlVerified) : true,
    };

    const updated = await tx.booking.update({
      where: { id: bookingId },
      data: { status: "ACTIVE", handoverData },
      include: { vehicle: true, customer: { select: SAFE_CUSTOMER_SELECT } },
    });

    await tx.auditLog.create({
      data: {
        userId: user.id,
        action: "HANDOVER_COMPLETED",
        entity: "BOOKING",
        entityId: bookingId,
        details: handoverData,
      },
    });

    return { status: 200, data: updated };
  });
}

export async function pgReturnBooking(bookingId: string, user: any, body: any) {
  const prisma = getPrismaClient()!;
  return prisma.$transaction(async (tx) => {
    const booking = await tx.booking.findUnique({ where: { id: bookingId }, include: { vehicle: true } });
    if (!booking) return { status: 404, message: "Booking not found" };
    if (user.role === "AGENCY_OWNER" && booking.vehicle.agencyId !== user.agency?.id) {
      return { status: 403, message: "Forbidden: booking belongs to another agency" };
    }
    if (booking.status !== "ACTIVE") {
      return { status: 400, message: `Booking must be ACTIVE before return inspection (current: ${booking.status})` };
    }

    const fuelPenalty = Number(body.fuelPenaltyFee) || 0;
    const damageFee = Number(body.damageFee) || 0;
    const lateFee = Number(body.lateFee) || 0;
    const deposit = Number(booking.securityDeposit);
    const netRefund = Math.max(0, deposit - fuelPenalty - damageFee - lateFee);

    const returnInspection = {
      odometerKm: Number(body.odometerKm) || 12200,
      fuelPercent: Number(body.fuelPercent) || 100,
      returnedAt: new Date().toISOString(),
      fuelPenaltyFee: fuelPenalty,
      damageFee,
      lateFee,
      depositRefunded: body.depositRefunded !== undefined ? Number(body.depositRefunded) : netRefund,
      notes: body.notes || "Return inspection cleared.",
    };

    const updated = await tx.booking.update({
      where: { id: bookingId },
      data: { status: "COMPLETED", returnInspection },
      include: { vehicle: true, customer: { select: SAFE_CUSTOMER_SELECT } },
    });

    await tx.vehicle.update({
      where: { id: booking.vehicleId },
      data: { status: "AVAILABLE" },
    });

    await tx.auditLog.create({
      data: {
        userId: user.id,
        action: "RETURN_COMPLETED_DEPOSIT_SETTLED",
        entity: "BOOKING",
        entityId: bookingId,
        details: returnInspection,
      },
    });

    return { status: 200, data: updated };
  });
}

export async function pgCreateVehicle(user: any, body: any) {
  const prisma = getPrismaClient()!;
  const agencyId = user.agency?.id;
  if (!agencyId && user.role !== "ADMIN") {
    return { status: 403, message: "Agency profile required to list vehicles" };
  }
  const targetAgencyId = agencyId || body.agencyId;
  if (!targetAgencyId) {
    return { status: 400, message: "agencyId is required" };
  }

  const brand = String(body.brand || "").trim();
  const model = String(body.model || "").trim();
  if (!brand || !model || !body.type || !body.fuelType || !body.transmission) {
    return { status: 400, message: "brand, model, type, fuelType, and transmission are required" };
  }

  const dailyRate = Number(body.pricing?.dailyRate ?? body.dailyRate ?? 1500);
  if (!Number.isFinite(dailyRate) || dailyRate <= 0) {
    return { status: 400, message: "dailyRate must be a positive number" };
  }

  try {
    const created = await prisma.vehicle.create({
      data: {
        agencyId: targetAgencyId,
        vehicleNumber: String(body.vehicleNumber || `KA-03-${Math.floor(1000 + Math.random() * 9000)}`).trim().toUpperCase(),
        brand,
        model,
        year: parseInt(body.year, 10) || 2024,
        type: body.type,
        category: body.category || "SEDAN",
        fuelType: body.fuelType,
        transmission: body.transmission,
        seatingCapacity: parseInt(body.seatingCapacity, 10) || 4,
        mileage: body.mileage || "18 km/l",
        description: body.description || "",
        features: Array.isArray(body.features) ? body.features : ["Air Conditioning", "Bluetooth"],
        status: "AVAILABLE",
        approvalStatus: "PENDING",
        pricing: {
          create: {
            dailyRate,
            weeklyRate: Number(body.pricing?.weeklyRate ?? body.weeklyRate ?? dailyRate * 6),
            monthlyRate: Number(body.pricing?.monthlyRate ?? body.monthlyRate ?? dailyRate * 22),
            securityDeposit: Number(body.pricing?.securityDeposit ?? body.securityDeposit ?? 5000),
            lateFeePerHour: Number(body.pricing?.lateFeePerHour ?? 250),
            currency: "INR",
          },
        },
        images: {
          create: body.images?.length
            ? body.images.map((img: any, idx: number) => ({
                url: img.url || img,
                isPrimary: idx === 0,
              }))
            : [
                {
                  url: "https://images.unsplash.com/photo-1549399542-7e3f8b79c341?auto=format&fit=crop&w=1200&q=80",
                  isPrimary: true,
                  caption: "Front view",
                },
              ],
        },
      },
      include: { pricing: true, images: true, agency: true },
    });

    return { status: 201, data: created };
  } catch (err: any) {
    if (err?.code === "P2002") {
      return { status: 409, message: "A vehicle with this registration plate already exists" };
    }
    throw err;
  }
}

export async function pgUpdateVehicleStatus(vehicleId: string, user: any, status: string) {
  const prisma = getPrismaClient()!;
  const vehicle = await prisma.vehicle.findFirst({ where: { id: vehicleId, isDeleted: false } });
  if (!vehicle) return { status: 404, message: "Vehicle not found" };
  if (user.role === "AGENCY_OWNER" && vehicle.agencyId !== user.agency?.id) {
    return { status: 403, message: "Forbidden: cannot modify another agency's vehicle" };
  }
  const updated = await prisma.vehicle.update({
    where: { id: vehicleId },
    data: { status: status as any },
    include: { pricing: true, images: true, agency: true },
  });
  return { status: 200, data: updated };
}

export async function pgApproveVehicle(vehicleId: string, adminUser: any, body: any) {
  const prisma = getPrismaClient()!;
  const vehicle = await prisma.vehicle.findUnique({ where: { id: vehicleId } });
  if (!vehicle) return { status: 404, message: "Vehicle not found" };
  const approvalStatus = body.approvalStatus || (body.isApproved ? "APPROVED" : "REJECTED");

  const updated = await prisma.$transaction(async (tx) => {
    const v = await tx.vehicle.update({
      where: { id: vehicleId },
      data: {
        approvalStatus: approvalStatus as any,
        ...(body.rejectionReason ? { rejectionReason: body.rejectionReason } : {}),
      },
    });
    await tx.auditLog.create({
      data: {
        userId: adminUser.id,
        action: approvalStatus === "APPROVED" ? "VEHICLE_APPROVED" : "VEHICLE_REJECTED",
        entity: "VEHICLE",
        entityId: vehicleId,
        details: { brand: vehicle.brand, model: vehicle.model, reason: body.rejectionReason || null },
      },
    });
    return v;
  });

  return { status: 200, data: updated };
}

export async function pgCreateMaintenance(vehicleId: string, user: any, body: any) {
  const prisma = getPrismaClient()!;
  const vehicle = await prisma.vehicle.findFirst({ where: { id: vehicleId, isDeleted: false } });
  if (!vehicle) return { status: 404, message: "Vehicle not found" };
  if (user.role === "AGENCY_OWNER" && vehicle.agencyId !== user.agency?.id) {
    return { status: 403, message: "Forbidden: cannot manage another agency's vehicle" };
  }

  const block = await prisma.$transaction(async (tx) => {
    await tx.vehicle.update({ where: { id: vehicleId }, data: { status: "MAINTENANCE" } });
    const created = await tx.maintenanceBlock.create({
      data: {
        vehicleId,
        startDate: new Date(body.startDate || Date.now()),
        endDate: new Date(body.endDate || Date.now() + 86400000 * 3),
        reason: body.reason || "Routine servicing",
        cost: body.cost ? Number(body.cost) : null,
        serviceCenter: body.serviceCenter || "Authorized Service Center",
        status: "IN_PROGRESS",
      },
    });
    await tx.auditLog.create({
      data: {
        userId: user.id,
        action: "MAINTENANCE_SCHEDULED",
        entity: "VEHICLE",
        entityId: vehicleId,
        details: { reason: created.reason, startDate: created.startDate, endDate: created.endDate },
      },
    });
    return created;
  });

  return { status: 201, data: block };
}

export async function pgDeleteMaintenance(vehicleId: string, blockId: string, user: any) {
  const prisma = getPrismaClient()!;
  const vehicle = await prisma.vehicle.findUnique({ where: { id: vehicleId } });
  if (!vehicle) return { status: 404, message: "Vehicle not found" };
  if (user.role === "AGENCY_OWNER" && vehicle.agencyId !== user.agency?.id) {
    return { status: 403, message: "Forbidden: cannot manage another agency's maintenance" };
  }

  await prisma.$transaction(async (tx) => {
    await tx.maintenanceBlock.deleteMany({ where: { id: blockId, vehicleId } });
    const remaining = await tx.maintenanceBlock.count({
      where: { vehicleId, status: { in: ["SCHEDULED", "IN_PROGRESS"] } },
    });
    if (remaining === 0) {
      await tx.vehicle.update({ where: { id: vehicleId }, data: { status: "AVAILABLE" } });
    }
    await tx.auditLog.create({
      data: {
        userId: user.id,
        action: "MAINTENANCE_COMPLETED_EARLY",
        entity: "VEHICLE",
        entityId: vehicleId,
        details: { blockId },
      },
    });
  });

  return { status: 200 };
}

export async function pgGetAgencyDashboard(user: any) {
  const prisma = getPrismaClient()!;
  const whereVeh = user.role === "ADMIN" ? { isDeleted: false } : { isDeleted: false, agencyId: user.agency?.id || "__none__" };
  const [vehicles, bookings] = await Promise.all([
    prisma.vehicle.findMany({ where: whereVeh }),
    prisma.booking.findMany({
      where: user.role === "ADMIN" ? undefined : { vehicle: { agencyId: user.agency?.id || "__none__" } },
      include: { vehicle: true, customer: { select: SAFE_CUSTOMER_SELECT } },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  const activeRentals = bookings.filter((b) => b.status === "ACTIVE").length;
  const totalRevenue = bookings
    .filter((b) => ["ACTIVE", "COMPLETED"].includes(b.status))
    .reduce((sum, b) => sum + Number(b.totalAmount), 0);

  return {
    totalVehicles: vehicles.length,
    availableVehicles: vehicles.filter((v) => v.status === "AVAILABLE" && v.approvalStatus === "APPROVED").length,
    pendingBookings: bookings.filter((b) => b.status === "PENDING").length,
    activeRentals,
    totalRevenue,
    utilizationRate: vehicles.length > 0 ? Math.round((activeRentals / vehicles.length) * 100) : 0,
    recentBookings: bookings.slice(0, 5),
  };
}

export async function pgGetAgencyVehicles(user: any) {
  const prisma = getPrismaClient()!;
  return prisma.vehicle.findMany({
    where: user.role === "ADMIN" ? { isDeleted: false } : { isDeleted: false, agencyId: user.agency?.id || "__none__" },
    include: { pricing: true, images: true, agency: true },
    orderBy: { createdAt: "desc" },
  });
}

export async function pgGetAgencyMaintenance(user: any) {
  const prisma = getPrismaClient()!;
  return prisma.maintenanceBlock.findMany({
    where: user.role === "ADMIN" ? undefined : { vehicle: { agencyId: user.agency?.id || "__none__" } },
    include: { vehicle: true },
    orderBy: { createdAt: "desc" },
  });
}

export async function pgGetAdminUsers(searchParams: URLSearchParams) {
  const prisma = getPrismaClient()!;
  const role = searchParams.get("role");
  const search = searchParams.get("search");
  const where: any = {};
  if (role && role !== "ALL") where.role = role;
  if (search) {
    where.OR = [
      { email: { contains: search, mode: "insensitive" } },
      { firstName: { contains: search, mode: "insensitive" } },
      { lastName: { contains: search, mode: "insensitive" } },
    ];
  }
  return prisma.user.findMany({
    where,
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      phone: true,
      role: true,
      isActive: true,
      emailVerified: true,
      mfaEnabled: true,
      createdAt: true,
      agency: { select: { id: true, name: true, city: true, isApproved: true } },
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function pgGetAdminAgencies() {
  const prisma = getPrismaClient()!;
  return prisma.agency.findMany({ orderBy: { createdAt: "desc" } });
}

export async function pgGetAdminVehicles() {
  const prisma = getPrismaClient()!;
  return prisma.vehicle.findMany({
    where: { isDeleted: false },
    include: { pricing: true, images: true, agency: true },
    orderBy: { createdAt: "desc" },
  });
}

export async function pgGetAuditLogs() {
  const prisma = getPrismaClient()!;
  const logs = await prisma.auditLog.findMany({
    include: { user: { select: { firstName: true, lastName: true, role: true } } },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return logs.map((l) => ({
    id: l.id,
    timestamp: l.createdAt.toISOString(),
    actorName: l.user ? `${l.user.firstName} ${l.user.lastName}` : "System",
    actorRole: l.user?.role || "SYSTEM",
    action: l.action,
    targetType: l.entity,
    targetId: l.entityId || "",
    details: typeof l.details === "string" ? l.details : JSON.stringify(l.details || {}),
  }));
}

export async function pgToggleUserStatus(userId: string, adminUser: any, isActive?: boolean) {
  const prisma = getPrismaClient()!;
  const target = await prisma.user.findUnique({ where: { id: userId } });
  if (!target) return null;
  const nextActive = isActive !== undefined ? Boolean(isActive) : !target.isActive;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: userId },
      data: { isActive: nextActive, ...(nextActive ? {} : { refreshToken: null }) },
    });
    if (!nextActive) {
      await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    await tx.auditLog.create({
      data: {
        userId: adminUser.id,
        action: nextActive ? "USER_ACTIVATED" : "USER_DEACTIVATED",
        entity: "USER",
        entityId: userId,
        details: { email: target.email },
      },
    });
    return updated;
  });
}

export async function pgToggleAgencyApproval(agencyId: string, adminUser: any, isApproved: boolean) {
  const prisma = getPrismaClient()!;
  const agency = await prisma.agency.findUnique({ where: { id: agencyId } });
  if (!agency) return null;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.agency.update({ where: { id: agencyId }, data: { isApproved: Boolean(isApproved) } });
    await tx.auditLog.create({
      data: {
        userId: adminUser.id,
        action: isApproved ? "AGENCY_VERIFIED" : "AGENCY_SUSPENDED",
        entity: "AGENCY",
        entityId: agencyId,
        details: { name: agency.name, city: agency.city },
      },
    });
    return updated;
  });
}

export async function pgOverrideBooking(bookingId: string, adminUser: any, body: any) {
  const prisma = getPrismaClient()!;
  const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
  if (!booking) return null;

  return prisma.$transaction(async (tx) => {
    const updated = await tx.booking.update({
      where: { id: bookingId },
      data: {
        status: (body.status || booking.status) as any,
        paymentStatus: (body.paymentStatus || booking.paymentStatus) as any,
      },
    });
    await tx.auditLog.create({
      data: {
        userId: adminUser.id,
        action: "BOOKING_STATUS_OVERRIDE",
        entity: "BOOKING",
        entityId: bookingId,
        details: { from: booking.status, to: updated.status, reason: body.reason || "Admin override" },
      },
    });
    return updated;
  });
}

export async function pgCreateReview(customerId: string, bookingId: string, body: any) {
  const prisma = getPrismaClient()!;
  const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
  if (!booking) return { status: 404, message: "Booking not found" };
  if (booking.customerId !== customerId) {
    return { status: 403, message: "Forbidden: cannot review another customer's booking" };
  }
  if (booking.status !== "COMPLETED") {
    return { status: 400, message: "Only completed rentals can be reviewed" };
  }
  const existing = await prisma.review.findUnique({ where: { bookingId } });
  if (existing) {
    return { status: 409, message: "A review already exists for this booking" };
  }
  const rating = Math.min(5, Math.max(1, Number(body.rating) || 5));
  const review = await prisma.review.create({
    data: {
      bookingId,
      vehicleId: booking.vehicleId,
      customerId,
      rating,
      comment: typeof body.comment === "string" ? body.comment.trim() : null,
    },
  });
  return { status: 201, data: review };
}

export async function pgCreateAuditLog(adminUser: any, body: any) {
  const prisma = getPrismaClient()!;
  const log = await prisma.auditLog.create({
    data: {
      userId: adminUser.id,
      action: body.action || "MANUAL_AUDIT_ENTRY",
      entity: body.targetType || "SYSTEM",
      entityId: body.targetId || "system",
      details: {
        message: body.details || "Administrative event logged",
        actorName: `${adminUser.firstName} ${adminUser.lastName}`,
        actorRole: adminUser.role,
      },
    },
  });
  return {
    id: log.id,
    timestamp: log.createdAt.toISOString(),
    actorName: `${adminUser.firstName} ${adminUser.lastName}`,
    actorRole: adminUser.role,
    action: log.action,
    targetType: log.entity,
    targetId: log.entityId || "system",
    details: body.details || "Administrative event logged",
  };
}

