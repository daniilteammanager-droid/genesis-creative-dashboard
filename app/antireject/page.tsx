import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth/server";
import Antireject from "./Antireject";

// ?tab=moderation — сразу на «✦ Модерация» (кнопка в Telegram и карточка на Главной).
export default async function AntirejectPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const me = await getProfile();
  if (!me) redirect("/login");
  return <Antireject moderation={(await searchParams).tab === "moderation"} />;
}
