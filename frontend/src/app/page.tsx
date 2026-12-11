"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Vehicle } from "../types";
import { apiRequest } from "../lib/api";
import VehicleCard from "../components/vehicles/VehicleCard";
import { Button } from "../components/ui/Button";
import {
  Car,
  Bike,
  ShieldCheck,
  CalendarCheck,
  Coins,
  ChevronRight,
  Building2,
  AlertCircle,
  Star,
  HelpCircle,
} from "lucide-react";

import { rentalDate, rentalRange, isPickupInPast, isValidTimeString } from "../lib/rentalDates";

const searchControl =
  "min-h-11 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 dark:border-gray-600 dark:bg-slate-900 dark:text-white";

const TIME_OPTIONS = [
  "06:00",
  "08:00",
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "14:00",
  "16:00",
  "18:00",
  "20:00",
  "22:00",
];

const POPULAR_CATEGORIES = [
  { label: "SUVs & 4x4", category: "SUV", desc: "Thar, XUV700 & highway tourers", icon: Car },
  { label: "Sedans", category: "SEDAN", desc: "City & business sedans", icon: Car },
  { label: "Hatchbacks", category: "HATCHBACK", desc: "Compact city commuters", icon: Car },
  { label: "Scooters", category: "SCOOTER", desc: "Activa & electric scooters", icon: Bike },
  { label: "Cruisers", category: "CRUISER", desc: "Royal Enfield & touring bikes", icon: Bike },
  { label: "Sports Bikes", category: "SPORTS_BIKE", desc: "Performance street motorcycles", icon: Bike },
];

const FAQS = [
  {
    q: "What documents are required to rent a vehicle on RentiGo?",
    a: "Renters need a valid Indian Driving Licence (LMV for four-wheelers, MCWG/MCWOG for two-wheelers) and a government-issued photo ID presented at vehicle handover.",
  },
  {
    q: "How does RentiGo prevent double bookings?",
    a: "Every reservation checks active bookings and scheduled maintenance blocks for your exact pickup and return dates and times before confirming.",
  },
  {
    q: "How are security deposits and refunds handled?",
    a: "Each vehicle displays its refundable security deposit upfront. Any fuel shortfall, late return fee, or verified damage adjustment is reconciled at return inspection before releasing the remaining deposit.",
  },
  {
    q: "Can I cancel my booking?",
    a: "Yes. Pending and approved bookings can be cancelled from your My Bookings page with a cancellation reason, subject to the booking's cancellation policy.",
  },
];

export default function HomePage() {
  const router = useRouter();
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  // Hero Quick Search
  const [type, setType] = useState<string>("");
  const [category, setCategory] = useState<string>("");
  const [city, setCity] = useState<string>("");
  const [branch, setBranch] = useState<string>("");
  const [returnCity, setReturnCity] = useState<string>("");
  const [maxPrice, setMaxPrice] = useState<string>("");
  const [search, setSearch] = useState("");
  const [startDate, setStartDate] = useState("");
  const [startTime, setStartTime] = useState("10:00");
  const [endDate, setEndDate] = useState("");
  const [endTime, setEndTime] = useState("10:00");
  const [dateError, setDateError] = useState("");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setCity(params.get("city") || "");
    setBranch(params.get("branch") || "");
    setReturnCity(params.get("returnCity") || "");
    setType(params.get("type") || "");
    setCategory(params.get("category") || "");
    setMaxPrice(params.get("maxPrice") || "");
    setSearch(params.get("search") || "");
    const st = params.get("startTime") || "10:00";
    const et = params.get("endTime") || "10:00";
    if (isValidTimeString(st)) setStartTime(st);
    if (isValidTimeString(et)) setEndTime(et);

    const range = rentalRange(params.get("startDate") || "", params.get("endDate") || "", st, et);
    if (range) {
      setStartDate(range.startDate);
      setEndDate(range.endDate);
    }
  }, []);

  useEffect(() => {
    setIsLoading(true);
    setLoadError(false);
    apiRequest<Vehicle[]>("/vehicles?limit=6", { requiresAuth: false })
      .then((data) => {
        setVehicles(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        setLoadError(true);
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, [attempt]);

  const handleHeroSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const params = new URLSearchParams(window.location.search);
    for (const key of [
      "startDate",
      "endDate",
      "startTime",
      "endTime",
      "city",
      "branch",
      "returnCity",
      "type",
      "category",
      "maxPrice",
      "search",
    ]) {
      params.delete(key);
    }

    if (startDate || endDate) {
      if (!isValidTimeString(startTime) || !isValidTimeString(endTime)) {
        setDateError("Select valid pickup and return times.");
        return;
      }
      if (!startDate || !endDate) {
        setDateError("Choose both a pickup date and a return date.");
        return;
      }
      if (isPickupInPast(startDate, startTime)) {
        setDateError("Pickup date and time cannot be in the past.");
        return;
      }
      const range = rentalRange(startDate, endDate, startTime, endTime);
      if (!range) {
        setDateError("Return date and time must be after pickup date and time.");
        return;
      }
      params.set("startDate", range.startDate);
      params.set("endDate", range.endDate);
      params.set("startTime", range.startTime);
      params.set("endTime", range.endTime);
    }

    if (type) params.set("type", type);
    if (category) params.set("category", category);
    if (city) params.set("city", city);
    if (branch) params.set("branch", branch);
    if (returnCity) params.set("returnCity", returnCity);
    if (maxPrice) params.set("maxPrice", maxPrice);
    if (search) params.set("search", search);
    router.push(`/vehicles?${params.toString()}`);
  };

  // Collect verified reviews from loaded vehicles (never fabricated)
  const verifiedReviews = vehicles.flatMap((v) =>
    (v.reviews || []).map((r) => ({ ...r, vehicleName: `${v.brand} ${v.model}` }))
  );

  return (
    <div className="flex flex-col min-h-screen">
      {/* 1. Hero & Prominent Search */}
      <section className="bg-slate-950 py-12 text-white lg:py-16">
        <div className="container mx-auto px-4 sm:px-6">
          <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-12">
            <div>
              <h1 className="max-w-xl text-3xl font-extrabold tracking-tight sm:text-5xl lg:text-6xl leading-tight">
                Rent cars and two-wheelers for your exact schedule
              </h1>
              <p className="mt-4 max-w-lg text-base leading-relaxed text-slate-300 sm:text-lg">
                Search by pickup city, date, and time. Compare transparent daily, weekly, and monthly rates with real-time availability checks.
              </p>
            </div>
            {vehicles.some((vehicle) => vehicle.images?.length) && (
              <div className="hidden gap-3 lg:grid lg:grid-cols-2">
                {vehicles
                  .filter((vehicle) => vehicle.images?.length)
                  .slice(0, 2)
                  .map((vehicle) => (
                    <img
                      key={vehicle.id}
                      src={(vehicle.images.find((image) => image.isPrimary) || vehicle.images[0]).url}
                      alt={`${vehicle.brand} ${vehicle.model} available for rent`}
                      className="aspect-[4/3] w-full rounded-xl object-cover"
                    />
                  ))}
              </div>
            )}
          </div>

          <form
            onSubmit={handleHeroSearch}
            aria-label="Search available vehicles"
            className="mt-8 rounded-2xl bg-white p-4 text-gray-950 shadow-lg dark:bg-slate-900 dark:text-white sm:p-6"
          >
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6 lg:items-end">
              <label className="grid min-w-0 gap-1.5 text-xs font-semibold" htmlFor="hero-city">
                Pickup city
                <select
                  id="hero-city"
                  className={searchControl}
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                >
                  <option value="">All cities</option>
                  <option value="Bengaluru">Bengaluru, KA</option>
                  <option value="Mumbai">Mumbai, MH</option>
                  <option value="Delhi NCR">Delhi NCR</option>
                  <option value="Goa">Goa</option>
                  <option value="Hyderabad">Hyderabad, TS</option>
                  <option value="Pune">Pune, MH</option>
                  <option value="Jaipur">Jaipur, RJ</option>
                </select>
              </label>

              <label className="grid min-w-0 gap-1.5 text-xs font-semibold" htmlFor="hero-start">
                Pickup date
                <input
                  id="hero-start"
                  type="date"
                  className={searchControl}
                  value={startDate}
                  min={rentalDate()}
                  aria-describedby={dateError ? "hero-date-error" : undefined}
                  onChange={(e) => {
                    setStartDate(e.target.value);
                    setDateError("");
                  }}
                />
              </label>

              <label className="grid min-w-0 gap-1.5 text-xs font-semibold" htmlFor="hero-start-time">
                Pickup time
                <select
                  id="hero-start-time"
                  className={searchControl}
                  value={startTime}
                  onChange={(e) => {
                    setStartTime(e.target.value);
                    setDateError("");
                  }}
                >
                  {TIME_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>

              <label className="grid min-w-0 gap-1.5 text-xs font-semibold" htmlFor="hero-end">
                Return date
                <input
                  id="hero-end"
                  type="date"
                  className={searchControl}
                  value={endDate}
                  min={startDate || rentalDate()}
                  aria-describedby={dateError ? "hero-date-error" : undefined}
                  onChange={(e) => {
                    setEndDate(e.target.value);
                    setDateError("");
                  }}
                />
              </label>

              <label className="grid min-w-0 gap-1.5 text-xs font-semibold" htmlFor="hero-end-time">
                Return time
                <select
                  id="hero-end-time"
                  className={searchControl}
                  value={endTime}
                  onChange={(e) => {
                    setEndTime(e.target.value);
                    setDateError("");
                  }}
                >
                  {TIME_OPTIONS.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>

              <Button type="submit" size="lg" className="min-h-11 w-full font-bold">
                Find Vehicles
              </Button>
            </div>

            {dateError && (
              <p id="hero-date-error" role="alert" className="mt-3 text-sm font-medium text-red-700 dark:text-red-300">
                {dateError}
              </p>
            )}

            <details className="mt-4 border-t border-gray-200 pt-3 text-sm dark:border-slate-700">
              <summary className="w-fit cursor-pointer rounded-sm text-xs font-semibold text-gray-700 dark:text-gray-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500">
                More search options (branch, return city, category, price, make/model)
              </summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
                <label className="grid gap-1 text-xs font-semibold" htmlFor="hero-branch">
                  Pickup branch / hub
                  <input
                    id="hero-branch"
                    type="text"
                    placeholder="e.g. Indiranagar or Airport"
                    className={searchControl}
                    value={branch}
                    onChange={(e) => setBranch(e.target.value)}
                  />
                </label>

                <label className="grid gap-1 text-xs font-semibold" htmlFor="hero-return-city">
                  Return city
                  <select
                    id="hero-return-city"
                    className={searchControl}
                    value={returnCity}
                    onChange={(e) => setReturnCity(e.target.value)}
                  >
                    <option value="">Same as pickup</option>
                    <option value="Bengaluru">Bengaluru, KA</option>
                    <option value="Mumbai">Mumbai, MH</option>
                    <option value="Delhi NCR">Delhi NCR</option>
                    <option value="Goa">Goa</option>
                    <option value="Hyderabad">Hyderabad, TS</option>
                    <option value="Pune">Pune, MH</option>
                    <option value="Jaipur">Jaipur, RJ</option>
                  </select>
                </label>

                <label className="grid gap-1 text-xs font-semibold" htmlFor="hero-type">
                  Vehicle type
                  <select
                    id="hero-type"
                    className={searchControl}
                    value={type}
                    onChange={(e) => setType(e.target.value)}
                  >
                    <option value="">All vehicle types</option>
                    <option value="FOUR_WHEELER">Cars and SUVs</option>
                    <option value="TWO_WHEELER">Bikes and scooters</option>
                  </select>
                </label>

                <label className="grid gap-1 text-xs font-semibold" htmlFor="hero-category">
                  Category
                  <select
                    id="hero-category"
                    className={searchControl}
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                  >
                    <option value="">All categories</option>
                    <option value="SUV">SUV</option>
                    <option value="SEDAN">Sedan</option>
                    <option value="HATCHBACK">Hatchback</option>
                    <option value="SCOOTER">Scooter</option>
                    <option value="CRUISER">Cruiser Bike</option>
                    <option value="SPORTS_BIKE">Sports Bike</option>
                  </select>
                </label>

                <label className="grid gap-1 text-xs font-semibold" htmlFor="hero-max-price">
                  Max daily rate (₹)
                  <input
                    id="hero-max-price"
                    type="number"
                    min={0}
                    placeholder="e.g. 3500"
                    className={searchControl}
                    value={maxPrice}
                    onChange={(e) => setMaxPrice(e.target.value)}
                  />
                </label>

                <label className="grid gap-1 text-xs font-semibold" htmlFor="hero-search">
                  Make or model
                  <input
                    id="hero-search"
                    type="search"
                    placeholder="e.g. Thar, Nexon, Activa"
                    className={searchControl}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
              </div>
            </details>
          </form>

          {/* Popular Indian Picks */}
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5 text-xs text-slate-300">
            <span>Popular picks:</span>
            <Link
              href="/vehicles?search=Thar"
              className="rounded-full bg-white/10 border border-white/15 px-3 py-1 hover:bg-white/20 text-white transition-colors flex items-center gap-1.5"
            >
              <Car className="h-3 w-3 text-blue-400" aria-hidden="true" />
              <span>Mahindra Thar 4x4</span>
            </Link>
            <Link
              href="/vehicles?search=Nexon"
              className="rounded-full bg-white/10 border border-white/15 px-3 py-1 hover:bg-white/20 text-white transition-colors flex items-center gap-1.5"
            >
              <Car className="h-3 w-3 text-blue-400" aria-hidden="true" />
              <span>Tata Nexon EV</span>
            </Link>
            <Link
              href="/vehicles?search=Classic"
              className="rounded-full bg-white/10 border border-white/15 px-3 py-1 hover:bg-white/20 text-white transition-colors flex items-center gap-1.5"
            >
              <Bike className="h-3 w-3 text-emerald-400" aria-hidden="true" />
              <span>Royal Enfield Classic 350</span>
            </Link>
            <Link
              href="/vehicles?search=Activa"
              className="rounded-full bg-white/10 border border-white/15 px-3 py-1 hover:bg-white/20 text-white transition-colors flex items-center gap-1.5"
            >
              <Bike className="h-3 w-3 text-emerald-400" aria-hidden="true" />
              <span>Honda Activa 6G</span>
            </Link>
          </div>
        </div>
      </section>

      {/* 2. Featured Vehicles */}
      <section className="py-14 container mx-auto px-4 sm:px-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between mb-8 gap-4">
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
              Featured Fleet
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-950 dark:text-white mt-1">
              Available Cars &amp; Two-Wheelers
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
              Book by the day, week, or month with live availability checks.
            </p>
          </div>

          <Link href="/vehicles">
            <Button variant="outline" className="flex items-center gap-1 text-xs">
              <span>View All Vehicles</span>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </Link>
        </div>

        {isLoading ? (
          <div aria-hidden="true" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div
                key={i}
                className="h-80 rounded-2xl bg-gray-200 animate-pulse dark:bg-gray-800"
              />
            ))}
          </div>
        ) : loadError ? (
          <div role="alert" className="rounded-2xl border border-gray-200 bg-white p-8 text-center dark:border-gray-800 dark:bg-gray-900">
            <AlertCircle className="mx-auto h-8 w-8 text-red-500 mb-2" />
            <h3 className="text-base font-bold text-gray-900 dark:text-white">Unable to load featured vehicles</h3>
            <p className="text-xs text-gray-500 mt-1">Please check your connection and try again.</p>
            <Button onClick={() => setAttempt((a) => a + 1)} variant="outline" size="sm" className="mt-4">
              Retry
            </Button>
          </div>
        ) : vehicles.length === 0 ? (
          <div className="rounded-2xl border border-gray-200 bg-white p-8 text-center dark:border-gray-800 dark:bg-gray-900">
            <p className="text-sm text-gray-500">No approved vehicles are currently listed.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {vehicles.map((v) => (
              <VehicleCard key={v.id} vehicle={v} />
            ))}
          </div>
        )}
      </section>

      {/* 3. Popular Vehicle Categories */}
      <section className="py-12 border-t border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-950">
        <div className="container mx-auto px-4 sm:px-6">
          <div className="mb-8">
            <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
              Browse by Category
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-950 dark:text-white mt-1">
              Popular Vehicle Categories
            </h2>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            {POPULAR_CATEGORIES.map((cat) => {
              const Icon = cat.icon;
              return (
                <Link
                  key={cat.category}
                  href={`/vehicles?category=${cat.category}`}
                  className="rounded-2xl border border-gray-200/80 bg-gray-50/60 p-4 hover:border-blue-500 hover:bg-blue-50/40 transition-colors dark:border-gray-800 dark:bg-gray-900 dark:hover:border-blue-500"
                >
                  <div className="h-9 w-9 rounded-lg bg-blue-100 dark:bg-blue-950/60 text-blue-600 flex items-center justify-center mb-3">
                    <Icon className="h-4 w-4" aria-hidden="true" />
                  </div>
                  <div className="text-sm font-bold text-gray-900 dark:text-white">{cat.label}</div>
                  <div className="text-xs text-gray-500 mt-0.5">{cat.desc}</div>
                </Link>
              );
            })}
          </div>
        </div>
      </section>

      {/* 4. Platform Capabilities */}
      <section className="bg-gray-100/60 dark:bg-gray-900/40 py-16 border-y border-gray-200/80 dark:border-gray-800">
        <div className="container mx-auto px-4 sm:px-6">
          <div className="text-center max-w-2xl mx-auto mb-12">
            <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
              Built for Real Operations
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-950 dark:text-white mt-1">
              Reliable Scheduling &amp; Transparent Pricing
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mt-2">
              Replacing manual spreadsheets and phone confirmations with structured availability checks and clear rate breakdowns.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="rounded-2xl border border-gray-200/80 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
              <div className="h-11 w-11 rounded-xl bg-blue-100 dark:bg-blue-950/60 text-blue-600 flex items-center justify-center mb-4">
                <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="text-base font-bold text-gray-900 dark:text-white mb-2">
                Overlap Conflict Prevention
              </h3>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                Date and time range checks verify active reservations before confirming a booking, preventing conflicting reservations on the same vehicle.
              </p>
            </div>

            <div className="rounded-2xl border border-gray-200/80 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
              <div className="h-11 w-11 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 flex items-center justify-center mb-4">
                <Coins className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="text-base font-bold text-gray-900 dark:text-white mb-2">
                Tiered Daily, Weekly &amp; Monthly Rates
              </h3>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                Quotes automatically apply the best eligible daily, weekly, or monthly rate tier along with itemized taxes and refundable security deposits.
              </p>
            </div>

            <div className="rounded-2xl border border-gray-200/80 bg-white p-6 shadow-sm dark:border-gray-800 dark:bg-gray-900">
              <div className="h-11 w-11 rounded-xl bg-purple-100 dark:bg-purple-950/60 text-purple-600 flex items-center justify-center mb-4">
                <CalendarCheck className="h-5 w-5" aria-hidden="true" />
              </div>
              <h3 className="text-base font-bold text-gray-900 dark:text-white mb-2">
                Maintenance Schedule Locks
              </h3>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                Agencies can block servicing windows so vehicles under maintenance are automatically excluded from conflicting booking requests.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 5. How RentiGo Works */}
      <section id="how-it-works" className="py-16 container mx-auto px-4 sm:px-6">
        <div className="text-center max-w-xl mx-auto mb-12">
          <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
            Simple 3-Step Flow
          </div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-950 dark:text-white mt-1">
            How RentiGo Works
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-8 text-center">
          <div className="flex flex-col items-center">
            <div className="h-12 w-12 rounded-full bg-blue-600 text-white font-black text-lg flex items-center justify-center mb-4">
              1
            </div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white mb-1">
              Select Vehicle, Dates &amp; Times
            </h3>
            <p className="text-xs text-gray-600 dark:text-gray-400 max-w-xs">
              Filter by city, category, and transmission, then review the itemized price quote and security deposit.
            </p>
          </div>

          <div className="flex flex-col items-center">
            <div className="h-12 w-12 rounded-full bg-blue-600 text-white font-black text-lg flex items-center justify-center mb-4">
              2
            </div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white mb-1">
              Request &amp; Agency Approval
            </h3>
            <p className="text-xs text-gray-600 dark:text-gray-400 max-w-xs">
              Submit your booking request with driving licence details. The agency reviews and confirms availability.
            </p>
          </div>

          <div className="flex flex-col items-center">
            <div className="h-12 w-12 rounded-full bg-blue-600 text-white font-black text-lg flex items-center justify-center mb-4">
              3
            </div>
            <h3 className="text-base font-bold text-gray-900 dark:text-white mb-1">
              Inspection, Pickup &amp; Return
            </h3>
            <p className="text-xs text-gray-600 dark:text-gray-400 max-w-xs">
              Complete handover verification at pickup, enjoy your trip, and settle return inspection for deposit release.
            </p>
          </div>
        </div>
      </section>

      {/* 6. Verified Customer Reviews */}
      <section className="py-12 border-t border-gray-200/80 dark:border-gray-800 bg-white dark:bg-gray-950">
        <div className="container mx-auto px-4 sm:px-6">
          <div className="mb-8">
            <div className="text-xs font-bold uppercase tracking-wider text-blue-600">
              Customer Feedback
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-950 dark:text-white mt-1">
              Verified Rental Reviews
            </h2>
          </div>

          {verifiedReviews.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {verifiedReviews.slice(0, 3).map((rev) => (
                <div
                  key={rev.id}
                  className="rounded-2xl border border-gray-200/80 bg-gray-50/50 p-5 dark:border-gray-800 dark:bg-gray-900"
                >
                  <div className="flex items-center gap-1 text-amber-500 mb-2">
                    <Star className="h-4 w-4 fill-amber-400" />
                    <span className="text-xs font-bold text-gray-900 dark:text-white">{rev.rating}/5</span>
                    <span className="text-xs text-gray-500 ml-2">{rev.vehicleName}</span>
                  </div>
                  <p className="text-sm text-gray-700 dark:text-gray-300">{rev.comment}</p>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-2xl border border-gray-200/80 bg-gray-50/60 p-6 text-sm text-gray-600 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-400">
              Verified reviews appear here only after customers complete a rental and submit feedback.
            </div>
          )}
        </div>
      </section>

      {/* 7. FAQ Section */}
      <section id="faq" className="py-14 bg-gray-50 dark:bg-gray-900/40 border-t border-gray-200/80 dark:border-gray-800">
        <div className="container mx-auto px-4 sm:px-6 max-w-3xl">
          <div className="text-center mb-8">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-blue-600">
              <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Frequently Asked Questions</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-gray-950 dark:text-white mt-1">
              Rental Policies &amp; Eligibility
            </h2>
          </div>

          <div className="space-y-3">
            {FAQS.map((item) => (
              <details
                key={item.q}
                className="rounded-xl border border-gray-200/80 bg-white p-4 dark:border-gray-800 dark:bg-gray-900"
              >
                <summary className="cursor-pointer text-sm font-bold text-gray-900 dark:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 rounded">
                  {item.q}
                </summary>
                <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">{item.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* 8. Become a Rental Partner */}
      <section className="bg-blue-900 text-white py-14">
        <div className="container mx-auto px-4 sm:px-6 flex flex-col md:flex-row items-center justify-between gap-8">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-blue-200 mb-2">
              <Building2 className="h-4 w-4" aria-hidden="true" />
              <span>Become a Rental Partner</span>
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold">
              List Your Fleet on RentiGo
            </h2>
            <p className="text-sm text-blue-100 mt-2 max-w-xl">
              Manage vehicle availability, tiered pricing, maintenance blocks, handovers, and return inspections from one agency dashboard.
            </p>
          </div>
          <Link href="/register">
            <Button size="lg" className="bg-white text-gray-950 hover:bg-slate-100 font-bold whitespace-nowrap">
              Register as Agency Owner
            </Button>
          </Link>
        </div>
      </section>
    </div>
  );
}
