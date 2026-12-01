// Код готового видео в Медиатеке (без серверных зависимостей — им пользуется и страница): код исходника с другой версией,
// как у Артёма на Railway. «vid-balance-t11-v1-b1-es-es.mp4» + v70 → «vid-balance-t11-v70-b1-es-es.mp4». Без vN в коде — null.

// «v70», «V70» и просто «70» — одна версия v70; другое — null.
export const versionOf = (s: string): string | null => {
  const v = s.trim().toLowerCase().replace(/^(?=\d)/, "v");
  return /^v\d{1,4}$/.test(v) ? v : null;
};

export function libraryName(sourceName: string, version: string): string | null {
  const stem = sourceName.replace(/\.[^.]+$/, "");
  return /-v\d+(?=-|$)/i.test(stem) ? `${stem.replace(/-v\d+(?=-|$)/i, `-${version.toLowerCase()}`)}.mp4` : null;
}
