"use client";

import React from "react";
import Link from "next/link";
import { Vehicle } from "../../types";
import { formatCurrency } from "../../lib/utils";
import {
  Car,
  Bike,
  Fuel,
  Users,
  Gauge,
  MapPin,
  Star,
  Heart,
  ShieldCheck,
} from "lucide-react";

interface VehicleCardProps {
  vehicle: Vehicle;
  dateQuery?: string;
  catalogQuery?: string;
  totalDays?: number;
  isSaved?: boolean;
  onToggleSave?: (vehicleId: string) => void;
}

export default function VehicleCard({
  vehicle,
  dateQuery = "",
  catalogQuery = "",
  totalDays,
  isSaved = false,
  onToggleSave,
}: VehicleCardProps) {
  const query = new URLSearchParams(dateQuery);
  if (catalogQuery) query.set("catalog", catalogQuery);
  const suffix = query.size ? `?${query.toString()}` : "";
  const primaryImg =
    vehicle.images?.find((img) => img.isPrimary)?.url ||
    vehicle.images?.[0]?.url ||
    "https://images.unsplash.com/photo-1552519507-da3b142c6e3d?auto=format&fit=crop&w=800&q=80";

  const isFourWheeler = vehicle.type === "FOUR_WHEELER";
  const dailyRate = Number(vehicle.pricing?.dailyRate || 0);
  const weeklyRate = Number(vehicle.pricing?.weeklyRate || 0);
  const monthlyRate = Number(vehicle.pricing?.monthlyRate || 0);
  const securityDeposit = Number(vehicle.pricing?.securityDeposit || 0);

  const weeklyDailyEq = Math.round(weeklyRate / 7);
  const monthlyDailyEq = Math.round(monthlyRate / 30);

  // Estimate rental total when user selected dates
  let estimatedTotal = 0;
  if (totalDays && totalDays > 0) {
    if (totalDays >= 30 && monthlyRate > 0) {
      const months = Math.floor(totalDays / 30);
      const rem = totalDays % 30;
      estimatedTotal = months * monthlyRate + rem * dailyRate;
    } else if (totalDays >= 7 && weeklyRate > 0) {
      const weeks = Math.floor(totalDays / 7);
      const rem = totalDays % 7;
      estimatedTotal = weeks * weeklyRate + rem * dailyRate;
    } else {
      estimatedTotal = totalDays * dailyRate;
    }
  }

  return (
    <article className="group relative flex flex-col overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-sm transition-shadow duration-200 hover:shadow-lg dark:border-gray-800 dark:bg-gray-900">
      {/* Thumbnail + Badges */}
      <div className="relative aspect-[16/10] w-full overflow-hidden bg-gray-100 dark:bg-gray-800">
        <img
          src={primaryImg}
          alt={`${vehicle.brand} ${vehicle.model} (${vehicle.year})`}
          loading="lazy"
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
        />

        <div className="absolute top-3 left-3 flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-sm">
          {isFourWheeler ? (
            <>
              <Car className="h-3.5 w-3.5 text-blue-400" aria-hidden="true" />
              <span>4-Wheeler</span>
            </>
          ) : (
            <>
              <Bike className="h-3.5 w-3.5 text-emerald-400" aria-hidden="true" />
              <span>2-Wheeler</span>
            </>
          )}
        </div>

        <div className="absolute top-3 right-3 flex items-center gap-1.5">
          <div className="flex items-center gap-1 rounded-full bg-white/95 px-2.5 py-0.5 text-xs font-bold text-gray-900 shadow-sm dark:bg-gray-950/95 dark:text-white">
            {vehicle.averageRating && vehicle.averageRating > 0 && (vehicle.totalReviews || 0) > 0 ? (
              <>
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                <span>{vehicle.averageRating}</span>
              </>
            ) : (
              <span className="text-[10px] text-gray-500 font-semibold px-0.5">New</span>
            )}
          </div>

          {onToggleSave && (
            <button
              type="button"
              onClick={() => onToggleSave(vehicle.id)}
              aria-label={isSaved ? `Remove ${vehicle.brand} ${vehicle.model} from saved vehicles` : `Save ${vehicle.brand} ${vehicle.model}`}
              aria-pressed={isSaved}
              className="flex h-7 w-7 items-center justify-center rounded-full bg-white/95 text-gray-700 shadow-sm hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 dark:bg-gray-950/95 dark:text-gray-200"
            >
              <Heart className={`h-3.5 w-3.5 ${isSaved ? "fill-red-500 text-red-500" : ""}`} />
            </button>
          )}
        </div>

        <div className="absolute bottom-2.5 left-3">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold shadow-sm ${
              vehicle.status === "AVAILABLE"
                ? "bg-emerald-600 text-white"
                : "bg-amber-600 text-white"
            }`}
          >
            {vehicle.status === "AVAILABLE" ? "Available" : vehicle.status}
          </span>
        </div>
      </div>

      {/* Body Content */}
      <div className="flex flex-1 flex-col p-5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-lg font-bold text-gray-900 group-hover:text-blue-600 dark:text-white transition-colors truncate">
              {vehicle.brand} {vehicle.model}
            </h3>
            <p className="text-xs font-medium text-gray-500">
              {vehicle.year} • {vehicle.category.replace("_", " ")}
            </p>
          </div>
          {vehicle.agency && (
            <div className="flex items-center gap-1 text-[11px] font-medium text-gray-500 max-w-[130px] shrink-0">
              <MapPin className="h-3 w-3 flex-shrink-0 text-blue-500" aria-hidden="true" />
              <span className="truncate">{vehicle.agency.city}</span>
            </div>
          )}
        </div>

        {/* Specs Pill Matrix */}
        <div className="my-4 grid grid-cols-3 gap-2 border-y border-gray-100 py-3 text-xs text-gray-600 dark:border-gray-800 dark:text-gray-300">
          <div className="flex items-center gap-1.5 min-w-0">
            <Fuel className="h-3.5 w-3.5 text-gray-400 shrink-0" aria-hidden="true" />
            <span className="truncate">{vehicle.fuelType}</span>
          </div>
          <div className="flex items-center gap-1.5 min-w-0">
            <Gauge className="h-3.5 w-3.5 text-gray-400 shrink-0" aria-hidden="true" />
            <span className="truncate">{vehicle.transmission}</span>
          </div>
          <div className="flex items-center gap-1.5 min-w-0">
            <Users className="h-3.5 w-3.5 text-gray-400 shrink-0" aria-hidden="true" />
            <span className="truncate">{vehicle.seatingCapacity} Seats</span>
          </div>
        </div>

        {/* Pricing & Deposit Summary */}
        <div className="mt-auto space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <span className="text-2xl font-black text-gray-950 dark:text-white">
                {formatCurrency(dailyRate)}
              </span>
              <span className="text-xs font-semibold text-gray-500"> / day</span>
              {estimatedTotal > 0 && totalDays && (
                <div className="text-xs font-semibold text-blue-600 dark:text-blue-400 mt-0.5">
                  Est. {formatCurrency(estimatedTotal)} for {totalDays} day{totalDays > 1 ? "s" : ""}
                </div>
              )}
            </div>
            <div className="text-right text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold">
              <span>Weekly: {formatCurrency(weeklyDailyEq)}/d</span>
              {monthlyDailyEq > 0 && (
                <span className="block text-[10px] text-gray-500 font-normal">
                  Monthly: {formatCurrency(monthlyDailyEq)}/d
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400">
            <span className="flex items-center gap-1">
              <ShieldCheck className="h-3.5 w-3.5 text-gray-400" aria-hidden="true" />
              <span>Refundable deposit: {formatCurrency(securityDeposit)}</span>
            </span>
          </div>

          <Link
            href={`/vehicles/${vehicle.id}${suffix}`}
            className="block w-full rounded-xl bg-gray-900 px-3 py-2.5 text-center text-sm font-semibold text-white transition-colors hover:bg-blue-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 dark:bg-gray-800 dark:hover:bg-blue-600"
          >
            View Details <span className="sr-only">for {vehicle.brand} {vehicle.model}</span>
          </Link>
        </div>
      </div>
    </article>
  );
}
