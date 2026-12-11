"use client";

import React from "react";
import { Search, RotateCcw, Car, Bike } from "lucide-react";

interface FilterState {
  search: string;
  type: string;
  category: string;
  fuelType: string;
  transmission: string;
  seatingCapacity: string;
  city: string;
  minPrice: string;
  maxPrice: string;
  sortBy: string;
}

interface VehicleFilterProps {
  filters: FilterState;
  onChange: (updated: Partial<FilterState>) => void;
  onReset: () => void;
  totalResults?: number;
}

export default function VehicleFilter({
  filters,
  onChange,
  onReset,
  totalResults,
}: VehicleFilterProps) {
  return (
    <div className="rounded-2xl border border-gray-200/80 bg-white p-5 shadow-sm dark:border-gray-800 dark:bg-gray-900 space-y-5">
      {/* Search Input & Quick Type Tabs */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        {/* Search */}
        <div className="flex-1">
          <label htmlFor="fleet-search" className="mb-1 block text-sm font-semibold">Make or model</label>
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              id="fleet-search"
              type="search"
              placeholder="For example, Thar, Activa or Nexon EV"
              value={filters.search}
              onChange={(e) => onChange({ search: e.target.value })}
              className="w-full rounded-xl border border-gray-200 bg-gray-50/50 py-2.5 pl-10 pr-4 text-sm text-gray-900 placeholder:text-gray-400 focus:ring-2 focus:ring-blue-500 focus:outline-none dark:border-gray-800 dark:bg-gray-800/50 dark:text-white"
            />
          </div>
        </div>

        {/* Vehicle Type Quick Segmented Control */}
        <div className="flex flex-wrap items-center rounded-xl bg-gray-100 p-1 dark:bg-gray-800 self-start lg:self-auto">
          <button
            onClick={() => onChange({ type: "" })}
            aria-pressed={filters.type === ""}
            className={`flex min-h-11 items-center gap-1.5 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 px-3.5 py-1.5 text-xs font-semibold transition-all ${
              filters.type === ""
                ? "bg-white text-gray-900 shadow-sm dark:bg-gray-900 dark:text-white"
                : "text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
            }`}
          >
            <span>All Fleet</span>
          </button>
          <button
            onClick={() => onChange({ type: "FOUR_WHEELER" })}
            aria-pressed={filters.type === "FOUR_WHEELER"}
            className={`flex min-h-11 items-center gap-1.5 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 px-3.5 py-1.5 text-xs font-semibold transition-all ${
              filters.type === "FOUR_WHEELER"
                ? "bg-white text-blue-600 shadow-sm dark:bg-gray-900 dark:text-blue-400"
                : "text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
            }`}
          >
            <Car className="h-3.5 w-3.5" />
            <span>Four-Wheelers</span>
          </button>
          <button
            onClick={() => onChange({ type: "TWO_WHEELER" })}
            aria-pressed={filters.type === "TWO_WHEELER"}
            className={`flex min-h-11 items-center gap-1.5 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 px-3.5 py-1.5 text-xs font-semibold transition-all ${
              filters.type === "TWO_WHEELER"
                ? "bg-white text-emerald-600 shadow-sm dark:bg-gray-900 dark:text-emerald-400"
                : "text-gray-600 hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
            }`}
          >
            <Bike className="h-3.5 w-3.5" />
            <span>Two-Wheelers</span>
          </button>
        </div>
      </div>

      {/* Dropdown Filters Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8 border-t border-gray-100 dark:border-gray-800 pt-4">
        {/* City */}
        <div>
          <label htmlFor="fleet-city" className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
            City
          </label>
          <select id="fleet-city"
            value={filters.city}
            onChange={(e) => onChange({ city: e.target.value })}
            className="w-full rounded-lg border border-gray-200 bg-white py-2 px-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
          >
            <option value="">All Cities</option>
            <option value="Bengaluru">Bengaluru, KA</option>
            <option value="Mumbai">Mumbai, MH</option>
            <option value="Delhi NCR">Delhi NCR</option>
            <option value="Goa">Goa</option>
            <option value="Hyderabad">Hyderabad, TS</option>
            <option value="Pune">Pune, MH</option>
            <option value="Jaipur">Jaipur, RJ</option>
          </select>
        </div>

        {/* Category */}
        <div>
          <label htmlFor="fleet-category" className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
            Category
          </label>
          <select id="fleet-category"
            value={filters.category}
            onChange={(e) => onChange({ category: e.target.value })}
            className="w-full rounded-lg border border-gray-200 bg-white py-2 px-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
          >
            <option value="">All Categories</option>
            <option value="SUV">SUV</option>
            <option value="SEDAN">Sedan</option>
            <option value="HATCHBACK">Hatchback</option>
            <option value="LUXURY">Luxury</option>
            <option value="SCOOTER">Scooter</option>
            <option value="CRUISER">Cruiser Bike</option>
            <option value="SPORTS_BIKE">Sports Bike</option>
          </select>
        </div>

        {/* Fuel Type */}
        <div>
          <label htmlFor="fleet-fuelType" className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
            Fuel Type
          </label>
          <select id="fleet-fuelType"
            value={filters.fuelType}
            onChange={(e) => onChange({ fuelType: e.target.value })}
            className="w-full rounded-lg border border-gray-200 bg-white py-2 px-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
          >
            <option value="">All Fuels</option>
            <option value="PETROL">Petrol</option>
            <option value="DIESEL">Diesel</option>
            <option value="ELECTRIC">Electric (EV)</option>
            <option value="HYBRID">Hybrid</option>
          </select>
        </div>

        {/* Transmission */}
        <div>
          <label htmlFor="fleet-transmission" className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
            Transmission
          </label>
          <select id="fleet-transmission"
            value={filters.transmission}
            onChange={(e) => onChange({ transmission: e.target.value })}
            className="w-full rounded-lg border border-gray-200 bg-white py-2 px-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
          >
            <option value="">Any</option>
            <option value="AUTOMATIC">Automatic</option>
            <option value="MANUAL">Manual</option>
          </select>
        </div>

        {/* Seating */}
        <div>
          <label htmlFor="fleet-seats" className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
            Seats
          </label>
          <select id="fleet-seats"
            value={filters.seatingCapacity}
            onChange={(e) => onChange({ seatingCapacity: e.target.value })}
            className="w-full rounded-lg border border-gray-200 bg-white py-2 px-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
          >
            <option value="">Any Seats</option>
            <option value="2">2+ Seats</option>
            <option value="4">4+ Seats</option>
            <option value="5">5+ Seats</option>
            <option value="7">7+ Seats</option>
          </select>
        </div>

        {/* Min Price */}
        <div>
          <label htmlFor="fleet-minPrice" className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
            Min Price (₹)
          </label>
          <input id="fleet-minPrice"
            type="number"
            placeholder="0"
            value={filters.minPrice}
            onChange={(e) => onChange({ minPrice: e.target.value })}
            className="w-full rounded-lg border border-gray-200 bg-white py-2 px-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
          />
        </div>

        {/* Max Price */}
        <div>
          <label htmlFor="fleet-maxPrice" className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
            Max Price (₹)
          </label>
          <input id="fleet-maxPrice"
            type="number"
            placeholder="10000"
            value={filters.maxPrice}
            onChange={(e) => onChange({ maxPrice: e.target.value })}
            className="w-full rounded-lg border border-gray-200 bg-white py-2 px-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
          />
        </div>

        {/* Sort By */}
        <div>
          <label htmlFor="fleet-sortBy" className="block text-[11px] font-semibold text-gray-500 uppercase tracking-wider mb-1">
            Sort By
          </label>
          <select id="fleet-sortBy"
            value={filters.sortBy}
            onChange={(e) => onChange({ sortBy: e.target.value })}
            className="w-full rounded-lg border border-gray-200 bg-white py-2 px-2.5 text-xs text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200"
          >
            <option value="newest">Newest Vehicles</option>
            <option value="price_low">Price: Low to High</option>
            <option value="price_high">Price: High to Low</option>
            <option value="rating">Highest Rated</option>
            <option value="popular">Most Popular</option>
          </select>
        </div>
      </div>

      {/* Footer bar with results count and reset */}
      <div className="flex items-center justify-between pt-1 text-xs text-gray-500 dark:text-gray-400">
        <div role="status">
          {totalResults !== undefined && (
            <span>
              Showing <strong className="text-gray-900 dark:text-white">{totalResults}</strong> matching vehicles
            </span>
          )}
        </div>
        <button
          onClick={onReset}
          className="flex items-center gap-1 font-medium text-gray-600 hover:text-blue-600 dark:text-gray-400 dark:hover:text-blue-400"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          <span>Reset Filters</span>
        </button>
      </div>
    </div>
  );
}
