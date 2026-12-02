import type { Profile } from "@/lib/auth/types";
import { listMetaKeys } from "@/lib/connections/metaKeys";
import { switchActiveKey } from "@/lib/connections/activeKey";
import { juniorDid } from "@/lib/telegram/links";
import { ToolError, type ToolDef } from "./protocol";

// Активная прилка Meta через AI (Decision 136): та же, что на «Интеграциях», — через неё дашборд ходит в Meta за всем:
// расход, кабинеты, Live Manager, антиотклон, автозалив (если своё приложение автозалива не подключено). Баеру — свои
// ключи; джуну — ключи его баера, только если ему открыты «Интеграции» (TOOL_AREAS в lib/nav.ts), и баеру — в Telegram.
// Сами ключи через AI не добавляются и не отдаются.

interface Ctx { me: Profile; tokenId?: string }
type Tool = ToolDef<Ctx>;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const keysView = async (userId: string) => (await listMetaKeys(userId)).map((k) => ({
  id: k.id, name: k.name, app_id: k.appId ?? undefined, active: k.active, can_write: k.canWrite,
  error: k.lastError ?? undefined, last_ok: k.lastOkAt?.slice(0, 16).replace("T", " "),
}));

const getMetaKeys: Tool = {
  name: "get_meta_keys",
  title: "Прилки Meta",
  description: "Ключи (прилки) Meta из «Интеграций»: имя, приложение, есть ли право управления, последняя ошибка и active — та одна, через которую дашборд ходит в Meta за всем (расход, кабинеты, Live Manager, антиотклон, автозалив); остальные лежат в запасе и кабинеты не опрашивают. Сменить активную — set_active_meta_key.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false, title: "Прилки Meta" },
  async run({ me }) {
    return { keys: await keysView(me.id) };
  },
};

const setActiveMetaKey: Tool = {
  name: "set_active_meta_key",
  title: "Сменить активную прилку Meta",
  description: "Сделать активной другую уже добавленную прилку Meta — дальше дашборд ходит в Meta только через неё: расход, кабинеты, Live Manager, антиотклон, автозалив. Нужна, когда у приложения кончился лимит («лимит запросов приложения», коды 4, 17, 32, 613) или ключ умер. Лимит кабинета (80000–80014) у Meta общий для всех прилок — смена прилки от него не спасает, только ожидание. Перед сменой дашборд сверяет кабинеты: новая прилка видит не все свои — смены нет, в ответе список (unseen); эти кабинеты перестанут обновляться, станут «пропал» и через два дня освободятся. Покажи список человеку и только с его «да» вызови снова с confirm: true.",
  inputSchema: {
    type: "object",
    properties: {
      key: { type: "string", description: "id из get_meta_keys или точное имя прилки." },
      confirm: { type: "boolean", description: "Человек видел список кабинетов, которых новая прилка не видит (unseen), и всё равно переключает." },
    },
    required: ["key"], additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true, title: "Сменить активную прилку Meta" },
  async run({ me }, a) {
    const want = str(a.key), keys = await listMetaKeys(me.id);
    const k = keys.find((x) => x.id === want) ?? keys.find((x) => x.name.toLowerCase() === want.toLowerCase());
    if (!k) throw new ToolError(`Нет такой прилки. Есть: ${keys.map((x) => `${x.name} (${x.id})`).join(", ") || "ни одной"}`);
    const r = await switchActiveKey(me.id, k.id, a.confirm === true).catch((e: unknown) => { throw new ToolError(e instanceof Error ? e.message : String(e)); });
    if (!r.switched) {
      return {
        switched: false, key: r.name, unseen: r.unseen.map((c) => c.name),
        note: `«${r.name}» не видит ${r.unseen.length} своих кабинетов — с ней они перестанут обновляться. Покажи список человеку; переключить всё равно — confirm: true.`,
      };
    }
    await juniorDid(me, `сделал активной прилку Meta «${r.name}» (через AI)`);
    return { switched: true, active: r.name, not_visible: r.unseen.length ? r.unseen.map((c) => c.name) : undefined, keys: await keysView(me.id) };
  },
};

export const KEY_TOOLS: Tool[] = [getMetaKeys, setActiveMetaKey];
