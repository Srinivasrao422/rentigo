import React from "react";
import Link from "next/link";
import { Car, ShieldCheck, Building2, Mail } from "lucide-react";

export default function Footer() {
  return (
    <footer className="border-t border-gray-200 bg-gray-50 dark:border-gray-800 dark:bg-gray-950/60 mt-auto">
      <div className="container mx-auto px-4 py-12 sm:px-6">
        <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 md:grid-cols-4">
          {/* Brand Col */}
          <div className="space-y-4">
            <Link href="/" className="flex items-center gap-2 w-fit">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-600 text-white">
                <Car className="h-5 w-5" />
              </div>
              <span className="text-xl font-black text-gray-950 dark:text-white">
                Renti<span className="text-blue-600">Go</span>
              </span>
            </Link>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Self-drive two-wheeler and four-wheeler rental marketplace across Indian cities with date-range availability checks and transparent pricing.
            </p>
          </div>

          {/* Fleet Navigation */}
          <div>
            <h4 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">
              Explore Fleet
            </h4>
            <ul className="space-y-2 text-sm text-gray-600 dark:text-gray-400">
              <li>
                <Link href="/vehicles" className="hover:text-blue-600 focus-visible:underline">
                  All Available Vehicles
                </Link>
              </li>
              <li>
                <Link href="/vehicles?type=FOUR_WHEELER" className="hover:text-blue-600 focus-visible:underline">
                  Cars &amp; SUVs (Four-Wheelers)
                </Link>
              </li>
              <li>
                <Link href="/vehicles?type=TWO_WHEELER" className="hover:text-blue-600 focus-visible:underline">
                  Bikes &amp; Scooters (Two-Wheelers)
                </Link>
              </li>
              <li>
                <Link href="/vehicles?fuelType=ELECTRIC" className="hover:text-blue-600 focus-visible:underline">
                  Electric Vehicles
                </Link>
              </li>
            </ul>
          </div>

          {/* Customer & Support */}
          <div>
            <h4 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">
              Renters &amp; Support
            </h4>
            <ul className="space-y-2 text-sm text-gray-600 dark:text-gray-400">
              <li>
                <Link href="/bookings" className="hover:text-blue-600 focus-visible:underline">
                  My Bookings &amp; Invoices
                </Link>
              </li>
              <li>
                <Link href="/#how-it-works" className="hover:text-blue-600 focus-visible:underline">
                  How RentiGo Works
                </Link>
              </li>
              <li>
                <Link href="/#faq" className="hover:text-blue-600 focus-visible:underline">
                  Rental FAQs &amp; Policies
                </Link>
              </li>
              <li className="flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
                <Mail className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                <a href="mailto:support@rentigo.in" className="hover:text-blue-600">
                  support@rentigo.in
                </a>
              </li>
            </ul>
          </div>

          {/* For Agencies */}
          <div>
            <h4 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">
              Agency Partners
            </h4>
            <ul className="space-y-2 text-sm text-gray-600 dark:text-gray-400">
              <li className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
                <span>Overlap-Protected Scheduling</span>
              </li>
              <li className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-blue-600 shrink-0" />
                <span>Fleet &amp; Maintenance Tools</span>
              </li>
              <li className="pt-1">
                <Link
                  href="/register"
                  className="inline-flex items-center text-xs font-semibold text-blue-600 hover:text-blue-700 underline"
                >
                  Become a Rental Partner &rarr;
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 border-t border-gray-200 pt-6 text-center text-xs text-gray-500 dark:border-gray-800 dark:text-gray-400">
          <p>&copy; {new Date().getFullYear()} RentiGo. All rights reserved.</p>
        </div>
      </div>
    </footer>
  );
}
