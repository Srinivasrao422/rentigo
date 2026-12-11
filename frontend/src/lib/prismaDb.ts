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
