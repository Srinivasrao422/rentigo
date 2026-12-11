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

  return prisma.$transaction(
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
    { isolationLevel: "Serializable" }
  );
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

