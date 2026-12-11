"use client";

import React, { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useAuthStore } from "../../store/authStore";
import { Button } from "../ui/Button";
import {
  Car,
  Bike,
  Shield,
  LogOut,
  Menu,
  X,
  ChevronDown,
  Building2,
  LayoutDashboard,
  CalendarCheck,
  UserCheck,
} from "lucide-react";
import { toast } from "sonner";

export default function Navbar() {
  const router = useRouter();
  const pathname = usePathname();
  const { user, logout } = useAuthStore();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const handleLogout = async () => {
    await logout();
    setUserMenuOpen(false);
    setMobileMenuOpen(false);
    toast.success("Logged out successfully");
    router.push("/");
  };

  const dashboardHref =
    user?.role === "ADMIN"
      ? "/dashboard/admin"
      : user?.role === "AGENCY_OWNER"
      ? "/dashboard/agency"
      : "/bookings";

  return (
    <header className="sticky top-0 z-40 w-full border-b border-gray-200/80 bg-white/95 backdrop-blur-md dark:border-gray-800 dark:bg-gray-950/95">
      <div className="container mx-auto flex h-16 items-center justify-between px-4 sm:px-6">
        {/* Brand */}
        <Link href="/" className="flex items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded-lg">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-md shadow-blue-500/20">
            <Car className="h-5 w-5" />
          </div>
          <div>
            <span className="text-xl font-black tracking-tight text-gray-950 dark:text-white">
              Renti<span className="text-blue-600">Go</span>
            </span>
          </div>
        </Link>

        {/* Desktop Nav Links */}
        <nav aria-label="Main navigation" className="hidden lg:flex items-center gap-6 text-sm font-medium text-gray-600 dark:text-gray-300">
          <Link
            href="/vehicles"
            className={`transition-colors hover:text-blue-600 dark:hover:text-white flex items-center gap-1.5 ${
              pathname === "/vehicles" ? "text-blue-600 font-semibold" : ""
            }`}
          >
            <span>All Vehicles</span>
          </Link>
          <Link
            href="/vehicles?type=FOUR_WHEELER"
            className="transition-colors hover:text-blue-600 dark:hover:text-white flex items-center gap-1.5"
          >
            <Car className="h-4 w-4 text-blue-500" />
            <span>Four-Wheelers</span>
          </Link>
          <Link
            href="/vehicles?type=TWO_WHEELER"
            className="transition-colors hover:text-blue-600 dark:hover:text-white flex items-center gap-1.5"
          >
            <Bike className="h-4 w-4 text-emerald-500" />
            <span>Two-Wheelers</span>
          </Link>

          {!user && (
            <Link
              href="/register"
              className="transition-colors hover:text-blue-600 dark:hover:text-white flex items-center gap-1.5"
            >
              <Building2 className="h-4 w-4 text-blue-600" />
              <span>List Your Vehicle</span>
            </Link>
          )}

          {user && user.role === "CUSTOMER" && (
            <Link
              href="/bookings"
              className={`transition-colors hover:text-blue-600 dark:hover:text-white flex items-center gap-1.5 ${
                pathname === "/bookings" ? "text-blue-600 font-semibold" : ""
              }`}
            >
              <CalendarCheck className="h-4 w-4" />
              <span>My Bookings</span>
            </Link>
          )}

          {user && user.role === "AGENCY_OWNER" && (
            <Link
              href="/dashboard/agency"
              className={`transition-colors hover:text-blue-600 flex items-center gap-1.5 ${
                pathname === "/dashboard/agency" ? "text-blue-600 font-semibold" : ""
              }`}
            >
              <Building2 className="h-4 w-4" />
              <span>My Dashboard</span>
            </Link>
          )}

          {user && user.role === "ADMIN" && (
            <Link
              href="/dashboard/admin"
              className={`transition-colors hover:text-purple-600 flex items-center gap-1.5 ${
                pathname === "/dashboard/admin" ? "text-purple-600 font-semibold" : ""
              }`}
            >
              <Shield className="h-4 w-4" />
              <span>Admin Dashboard</span>
            </Link>
          )}
        </nav>

        {/* Right Auth / Account Menu */}
        <div className="hidden lg:flex items-center gap-3">
          {user ? (
            <div className="relative">
              <button
                type="button"
                aria-expanded={userMenuOpen}
                aria-haspopup="menu"
                onClick={() => setUserMenuOpen(!userMenuOpen)}
                className="flex items-center gap-2 rounded-full border border-gray-200 py-1 pl-1 pr-3 hover:bg-gray-50 dark:border-gray-800 dark:hover:bg-gray-900 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                <div className="h-8 w-8 rounded-full bg-blue-600 text-white flex items-center justify-center text-xs font-bold">
                  {user.firstName?.[0] || "U"}
                  {user.lastName?.[0] || ""}
                </div>
                <div className="text-left text-xs">
                  <div className="font-semibold text-gray-900 dark:text-white leading-tight">
                    {user.firstName}
                  </div>
                  <div className="text-[10px] text-gray-500 uppercase tracking-wider">
                    {user.role.replace("_", " ")}
                  </div>
                </div>
                <ChevronDown className="h-3.5 w-3.5 text-gray-400" />
              </button>

              {userMenuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 mt-2 w-56 rounded-xl bg-white p-2 shadow-xl border border-gray-100 dark:bg-gray-900 dark:border-gray-800 z-50"
                >
                  <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-800 mb-1">
                    <p className="text-xs font-semibold text-gray-900 dark:text-white truncate">
                      {user.firstName} {user.lastName}
                    </p>
                    <p className="text-[11px] text-gray-500 truncate">{user.email}</p>
                  </div>

                  <Link
                    href={dashboardHref}
                    role="menuitem"
                    onClick={() => setUserMenuOpen(false)}
                    className="w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 flex items-center gap-2 text-gray-700 dark:text-gray-200"
                  >
                    <LayoutDashboard className="h-4 w-4 text-blue-600" />
                    <span>My Dashboard</span>
                  </Link>

                  {user.role === "CUSTOMER" && (
                    <Link
                      href="/bookings"
                      role="menuitem"
                      onClick={() => setUserMenuOpen(false)}
                      className="w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 flex items-center gap-2 text-gray-700 dark:text-gray-200"
                    >
                      <CalendarCheck className="h-4 w-4 text-emerald-600" />
                      <span>My Bookings</span>
                    </Link>
                  )}

                  <Link
                    href="/vehicles"
                    role="menuitem"
                    onClick={() => setUserMenuOpen(false)}
                    className="w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 flex items-center gap-2 text-gray-700 dark:text-gray-200"
                  >
                    <UserCheck className="h-4 w-4 text-gray-500" />
                    <span>Browse Fleet</span>
                  </Link>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleLogout}
                    className="w-full text-left px-3 py-2 text-xs rounded-lg hover:bg-red-50 text-red-600 dark:hover:bg-red-950/40 flex items-center gap-2 mt-1"
                  >
                    <LogOut className="h-4 w-4" />
                    <span>Logout</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Link href="/login">
                <Button variant="ghost" size="sm">
                  Sign In
                </Button>
              </Link>
              <Link href="/register">
                <Button size="sm">Register</Button>
              </Link>
            </div>
          )}
        </div>

        {/* Mobile menu toggle */}
        <div className="flex lg:hidden items-center gap-2">
          <button
            type="button"
            aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="p-2 text-gray-600 hover:text-gray-900 dark:text-gray-300 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            {mobileMenuOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
          </button>
        </div>
      </div>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden border-b border-gray-200 bg-white px-4 py-4 dark:border-gray-800 dark:bg-gray-950">
          <nav aria-label="Mobile navigation" className="flex flex-col gap-3">
            <Link
              href="/vehicles"
              onClick={() => setMobileMenuOpen(false)}
              className="py-2 text-sm font-medium text-gray-700 dark:text-gray-200"
            >
              All Vehicles
            </Link>
            <Link
              href="/vehicles?type=FOUR_WHEELER"
              onClick={() => setMobileMenuOpen(false)}
              className="py-2 text-sm font-medium text-gray-700 dark:text-gray-200"
            >
              Four-Wheelers
            </Link>
            <Link
              href="/vehicles?type=TWO_WHEELER"
              onClick={() => setMobileMenuOpen(false)}
              className="py-2 text-sm font-medium text-gray-700 dark:text-gray-200"
            >
              Two-Wheelers
            </Link>
            {!user && (
              <Link
                href="/register"
                onClick={() => setMobileMenuOpen(false)}
                className="py-2 text-sm font-medium text-blue-600"
              >
                List Your Vehicle / Become a Partner
              </Link>
            )}

            {user ? (
              <>
                <Link
                  href={dashboardHref}
                  onClick={() => setMobileMenuOpen(false)}
                  className="py-2 text-sm font-semibold text-blue-600"
                >
                  My Dashboard
                </Link>
                {user.role === "CUSTOMER" && (
                  <Link
                    href="/bookings"
                    onClick={() => setMobileMenuOpen(false)}
                    className="py-2 text-sm font-medium text-gray-700 dark:text-gray-200"
                  >
                    My Bookings
                  </Link>
                )}
                <button
                  type="button"
                  onClick={handleLogout}
                  className="py-2 text-left text-sm font-medium text-red-600"
                >
                  Logout
                </button>
              </>
            ) : (
              <div className="flex gap-2 pt-2">
                <Link
                  href="/login"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex-1"
                >
                  <Button variant="outline" className="w-full">
                    Sign In
                  </Button>
                </Link>
                <Link
                  href="/register"
                  onClick={() => setMobileMenuOpen(false)}
                  className="flex-1"
                >
                  <Button className="w-full">Register</Button>
                </Link>
              </div>
            )}
          </nav>
        </div>
      )}
    </header>
  );
}
