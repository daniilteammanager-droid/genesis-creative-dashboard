import { S3Client, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { NextResponse } from "next/server";
import { getSeat } from "@/lib/auth/server";
import { mayManageKey, maySeeKey } from "@/lib/creatives/access";
import { libraryOf, type MediaFile } from "@/lib/creatives/media";
import { libraryScope } from "@/lib/warehouse/creatives";
import { facesOf } from "@/lib/creatives/faces";
import { folderOf } from "@/lib/creatives/folders";
import { foldersOf } from "@/lib/creatives/foldersDb";

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
});

/** Basename без расширения, нижний регистр — ключ для сопоставления */
function fileBasename(key: string): string {
  const filename = key.split("/").pop() ?? "";
  return filename.toLowerCase().replace(/\.(mov|mp4|jpg|jpeg|png|webp)$/i, "");
}

export async function GET(req: Request) {
  try {
    // Баер не видит папок других баеров (Decision 077). Middleware пускает только
    // вошедших, но роль он не знает — её проверяем здесь.
    const me = await getSeat();
    if (!me) return NextResponse.json({ error: "Нужно войти" }, { status: 401 });

    const allFiles: { key: string; url: string; size: number }[] = [];
    let continuationToken: string | undefined;

    // Собираем все объекты из bucket с пагинацией
    do {
      const command = new ListObjectsV2Command({
        Bucket: process.env.R2_BUCKET_NAME,
        ContinuationToken: continuationToken,
      });
      const response = await s3.send(command);

      for (const file of response.Contents ?? []) {
        if (file.Key) {
          allFiles.push({
            key: file.Key,
            url: `${process.env.R2_PUBLIC_URL}/${file.Key}`,
            size: file.Size ?? 0,
          });
        }
      }

      continuationToken = response.IsTruncated
        ? response.NextContinuationToken
        : undefined;
    } while (continuationToken);

    // Строим карту: basename → posterUrl  из папки thumbnails/
    const thumbnailMap = new Map<string, string>();
    for (const file of allFiles) {
      if (file.key.startsWith("thumbnails/")) {
        thumbnailMap.set(fileBasename(file.key), file.url);
      }
    }

    // Возвращаем медиафайлы (без thumbnails/), для видео добавляем posterUrl
    const mediaFiles = allFiles
      // variants/ — результаты уникализации (Decision 076), originals/ — исходники до сжатия (Decision 080): не крео библиотеки.
      // originals/bN/ папкой баера не считается — без этого баеру уходили исходники чужих баеров (01.12.2026: 114 файлов у b1).
      .filter((f) => !/^(thumbnails|variants|originals)\//.test(f.key) && maySeeKey(me, f.key))
      .map((f) => {
        const isVideo = /\.(mov|mp4)$/i.test(f.key);
        const posterUrl = isVideo ? thumbnailMap.get(fileBasename(f.key)) : undefined;
        const own = mayManageKey(me, f.key);
        return posterUrl ? { ...f, posterUrl, own } : { ...f, own };
      });

    // ?for=library — Медиатека: баеру только его крео — из его статистики и свои загрузки
    // (03.11.2026). Плитке нужен весь список: файл к строке ищется по всему бакету (Decision 036).
    // У каждого файла — лицо и папка: вкладки Роман / Рики и папки внутри (01.12.2026).
    if (new URL(req.url).searchParams.get("for") === "library") {
      let list: MediaFile[] = mediaFiles;
      if (me.role === "buyer") {
        const { names, suffixes } = await libraryScope(me.id);
        list = libraryOf(mediaFiles, names, suffixes);
      }
      const keys = list.map((f) => f.key);
      const [faces, folders] = await Promise.all([facesOf(keys), foldersOf(keys)]);
      return NextResponse.json(list.map((f) => ({ ...f, face: faces.get(f.key) ?? null, folder: folderOf(f.key, folders.get(f.key)) })),
        { headers: { "Cache-Control": "private, no-store" } });
    }

    return NextResponse.json(mediaFiles, {
      headers: {
        // Только браузер, 5 минут. Не public: список свой у каждого баера, и общий
        // кэш CDN отдал бы один список всем.
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json(
      { error: "Failed to load media" },
      { status: 500 }
    );
  }
}
