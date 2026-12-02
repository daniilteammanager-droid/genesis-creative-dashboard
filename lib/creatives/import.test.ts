// Самопроверка импорта по ссылке и папок Медиатеки. Запуск: npx tsx lib/creatives/import.test.ts
// Ходит в интернет за маленькой картинкой (только чтение); в R2 не пишет — вместо него подставной клиент.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { blockedIp, checkUrl, directUrl, open, sniff, toR2, MAX_BYTES } from "./import";
import { byFolder, defaultFolder, folderLabel, folderName, folderOf } from "./folders";

// Адреса
for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "not-an-ip"])
  assert.equal(blockedIp(ip), true, ip);
for (const ip of ["8.8.8.8", "142.250.74.14", "2a00:1450:4001:82b::200e"]) assert.equal(blockedIp(ip), false, ip);

// Ссылки
assert.throws(() => directUrl("ftp://x.com/a.mp4"), /http или https/);
assert.throws(() => directUrl("file:///etc/passwd"), /http или https/);
assert.throws(() => directUrl("http://127.0.0.1/a.mp4"), /внутренний/);
assert.throws(() => directUrl("http://[::1]/a.mp4"), /внутренний/);
assert.throws(() => directUrl("http://0x7f000001/a.mp4"), /внутренний/, "URL приводит 0x7f000001 к 127.0.0.1");
assert.throws(() => directUrl("https://x.com:8443/a.mp4"), /порту/);
assert.throws(() => directUrl("не ссылка"), /не ссылка/);
assert.equal(directUrl("https://drive.google.com/file/d/1AbC-d_9/view?usp=sharing").href, "https://drive.usercontent.google.com/download?id=1AbC-d_9&export=download&confirm=t");
assert.equal(directUrl("https://drive.google.com/open?id=XYZ").searchParams.get("id"), "XYZ");
assert.equal(directUrl("https://www.dropbox.com/scl/fi/abc/v.mp4?rlkey=k&dl=0").searchParams.get("dl"), "1");
assert.equal(directUrl("https://pub-1.r2.dev/b1/v.mp4").href, "https://pub-1.r2.dev/b1/v.mp4");
assert.doesNotThrow(() => checkUrl(new URL("https://x.com:443/a")));

// Первые байты
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from("ftypisom")]);
assert.equal(sniff(mp4), "video");
assert.equal(sniff(Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from("wide0000")])), "video", "старый .mov");
assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), "image");
assert.equal(sniff(Buffer.from("RIFF\0\0\0\0WEBPVP8 ")), "image");
assert.equal(sniff(Buffer.from("\n<!DOCTYPE html><html>")), "page");
assert.equal(sniff(Buffer.from("PK\u0003\u0004 zip архив")), null);

// Папки
assert.equal(folderName("Edit", []), "edit", "подход — одним словом, нижний регистр");
assert.equal(folderName("  QA ", []), "qa");
assert.equal(folderName("Старые  нейминги", []), "Старые нейминги");
assert.equal(folderName("старые нейминги", ["Старые нейминги"]), "Старые нейминги", "написание — как у существующей");
assert.equal(folderName("", []), null);
assert.equal(folderName("Без подхода", []), null);
assert.throws(() => folderName("x".repeat(41), []), /40/);
assert.equal(folderOf("b1/vid-edit-t44-v1-b1-es.mp4", undefined), "edit");
assert.equal(folderOf("b1/edit1-es.mp4", "Старые нейминги"), "Старые нейминги");
assert.equal(defaultFolder("b1/edit1-es.mp4"), "", "папка баера — не подход");
assert.equal(defaultFolder("balance/balance5-off-es-tg.mp4"), "balance", "старое имя — по папке R2");
assert.deepEqual(["", "Старые нейминги", "storytell", "edit"].sort(byFolder), ["edit", "storytell", "Старые нейминги", ""]);
assert.equal(folderLabel("qa"), "QA");
assert.equal(folderLabel(""), "Без подхода");
assert.equal(folderLabel("Старые нейминги"), "Старые нейминги");

// Поток → R2: подставной клиент записывает команды.
type Cmd = { constructor: { name: string }; input: Record<string, unknown> };
function fake(failPart?: number) {
  const log: { op: string; size?: number; part?: number }[] = [];
  return {
    log,
    async send(c: Cmd) {
      const op = c.constructor.name.replace("Command", "");
      const body = c.input.Body as Buffer | undefined;
      log.push({ op, size: body?.length, part: c.input.PartNumber as number | undefined });
      if (op === "UploadPart" && c.input.PartNumber === failPart) throw new Error("R2 упал");
      if (op === "CreateMultipartUpload") return { UploadId: "u1" };
      if (op === "UploadPart") return { ETag: `e${c.input.PartNumber}` };
      return {};
    },
  };
}
const MB = 1024 ** 2;
const chunks = (total: number, step: number, head = mp4) => Readable.from((function* () {
  let left = total;
  let first = true;
  while (left > 0) {
    const n = Math.min(step, left);
    const b = Buffer.alloc(n, 7);
    if (first) { head.copy(b); first = false; }
    left -= n;
    yield b;
  }
})());

(async () => {
  const small = fake();
  assert.equal(await toR2(chunks(3 * MB, 64 * 1024), "b1/a.mp4", "a.mp4", small as never), 3 * MB);
  assert.deepEqual(small.log.map((x) => x.op), ["PutObject"], "до 16 МБ — одним PUT");

  const big = fake();
  assert.equal(await toR2(chunks(40 * MB + 5, 1_000_003), "b1/a.mp4", "a.mp4", big as never), 40 * MB + 5);
  const parts = big.log.filter((x) => x.op === "UploadPart");
  assert.deepEqual(parts.map((x) => x.size), [16 * MB, 16 * MB, 8 * MB + 5], "куски одного размера, кроме последнего");
  assert.deepEqual(parts.map((x) => x.part).sort(), [1, 2, 3]);
  assert.equal(big.log[0].op, "CreateMultipartUpload");
  assert.equal(big.log.at(-1)!.op, "CompleteMultipartUpload");

  const broken = fake(2);
  await assert.rejects(toR2(chunks(50 * MB, MB), "b1/a.mp4", "a.mp4", broken as never), /R2 упал/);
  assert.equal(broken.log.at(-1)!.op, "AbortMultipartUpload", "упало — загрузка отменена");

  await assert.rejects(toR2(chunks(MB, MB, Buffer.from("<html><body>Drive</body>")), "b1/a.mp4", "a.mp4", fake() as never), /страница, а не файл/);
  await assert.rejects(toR2(chunks(MB, MB), "b1/a.jpg", "a.jpg", fake() as never), /не картинка/);
  await assert.rejects(toR2(Readable.from([]), "b1/a.mp4", "a.mp4", fake() as never), /пустой/);
  assert.equal(MAX_BYTES, 1024 ** 3);

  // Внутренний адрес не скачивается и по имени: localhost резолвится в 127.0.0.1 — отказ при соединении.
  const srv = createServer((_q, r) => r.end("secret")).listen(0);
  const port = (srv.address() as { port: number }).port;
  await assert.rejects(open(new URL(`http://localhost:${port}/`), AbortSignal.timeout(5000)), /внутренний адрес/);
  srv.close();

  // Настоящая публичная картинка: DNS, https, редиректов нет — первые байты PNG.
  const res = await open(new URL("https://www.google.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png"), AbortSignal.timeout(15000));
  const pic = fake();
  const n = await toR2(res, "b1/logo.png", "logo.png", pic as never);
  assert.ok(n > 1000 && pic.log[0].op === "PutObject");

  console.log("import + folders: ok");
})().catch((e) => { console.error(e); process.exit(1); });
