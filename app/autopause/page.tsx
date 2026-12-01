import { redirect } from "next/navigation";
import { getSeat } from "@/lib/auth/server";
import Autopause from "./Autopause";

// Автопауза (просьба Артёма b1, 28.11.2026). Баер — своя, джун — его баера (middleware пускает по разделу),
// владелец и тимлид — любой баер. Права проверяет и /api/autopause.
export default async function AutopausePage() {
  const seat = await getSeat();
  if (!seat) redirect("/login");
  return <Autopause team={seat.role === "main" || seat.role === "teamlead"} />;
}
