export function rentalDate(offset = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

export function isValidTimeString(time: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

export function rentalDateTime(date: string, time = "10:00"): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const safeTime = isValidTimeString(time) ? time : "10:00";
  const parsed = new Date(`${date}T${safeTime}:00`);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString();
}

export function isPickupInPast(startDate: string, startTime = "10:00"): boolean {
  const iso = rentalDateTime(startDate, startTime);
  if (!iso) return true;
  // Allow same-day pickup if selected time is not earlier than current time (with 5-min grace)
  return new Date(iso).getTime() < Date.now() - 5 * 60 * 1000;
}

export function rentalRange(
  startDate: string,
  endDate: string,
  startTime = "10:00",
  endTime = "10:00"
): { startDate: string; endDate: string; startTime: string; endTime: string } | null {
  const safeStartTime = isValidTimeString(startTime) ? startTime : "10:00";
  const safeEndTime = isValidTimeString(endTime) ? endTime : "10:00";
  const startIso = rentalDateTime(startDate, safeStartTime);
  const endIso = rentalDateTime(endDate, safeEndTime);
  if (!startIso || !endIso) return null;
  if (new Date(endIso).getTime() <= new Date(startIso).getTime()) {
    return null;
  }
  return {
    startDate,
    endDate,
    startTime: safeStartTime,
    endTime: safeEndTime,
  };
}
