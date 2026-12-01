// Самопроверка выбора исходника v1. Запуск: npx tsx lib/uniq/source.test.ts
import assert from "node:assert/strict";
import { pickSource, v1Name } from "./source";
import { libraryName, versionOf } from "./name";

assert.equal(v1Name("vid-storytell-t26-v9-b1-es-es"), "vid-storytell-t26-v1-b1-es-es");
const keys = [
  "vid/vid-storytell-t26-v1-b1-es-es.mp4", "vid/vid-storytell-t26-v9-b1-es-es.mp4",
  "thumbnails/vid-storytell-t26-v1-b1-es-es.jpg", "variants/x.mp4", "vid/vid-balance-t30-v1-b3-es-mx.mp4",
];
assert.equal(pickSource("vid-storytell-t26-v9-b1-es-es", keys), "vid/vid-storytell-t26-v1-b1-es-es.mp4");
// Нет v1 в этом гео — v1 той же съёмки в другом.
assert.equal(pickSource("vid-balance-t30-v9-b3-es-es", keys), "vid/vid-balance-t30-v1-b3-es-mx.mp4");
assert.equal(pickSource("vid-other-t1-v2-b1-es-es", keys), null);
// Есть исходник до сжатия — берём его.
assert.equal(pickSource("vid-storytell-t26-v9-b1-es-es", [...keys, "originals/vid/vid-storytell-t26-v1-b1-es-es.mov"]), "originals/vid/vid-storytell-t26-v1-b1-es-es.mov");
// Код в Медиатеке: та же съёмка, другая версия; расширение — mp4 (монтаж всегда mp4).
assert.equal(libraryName("vid-balance-t11-v1-b1-es-es.mp4", "v70"), "vid-balance-t11-v70-b1-es-es.mp4");
assert.equal(libraryName("vid-edit-t44-v1-b1-es.MOV", "V71"), "vid-edit-t44-v71-b1-es.mp4");
assert.equal(libraryName("vid-x-t3-v2", "v9"), "vid-x-t3-v9.mp4");
assert.equal(libraryName("edit12-es.mp4", "v70"), null);
assert.equal(versionOf(" V70 "), "v70");
assert.equal(versionOf("70"), "v70");
assert.equal(versionOf("v7a"), null);
console.log("ok");
