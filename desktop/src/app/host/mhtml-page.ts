interface Part {
  type: string;
  names: string[];
  body: Buffer;
}

function header(head: string, name: string): string {
  return new RegExp(`^${name}:\\s*(.*(?:\\r?\\n[ \\t].*)*)`, "im").exec(head)?.[1]?.replace(/\r?\n[ \t]+/g, " ").trim() ?? "";
}

function decode(body: string, encoding: string): Buffer {
  if (encoding === "base64") return Buffer.from(body, "base64");
  if (encoding !== "quoted-printable") return Buffer.from(body, "latin1");
  const text = body.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(text, "latin1");
}

function parts(mhtml: Buffer): Part[] {
  const raw = mhtml.toString("latin1");
  const boundary = /boundary="([^"]+)"/i.exec(raw.slice(0, raw.search(/\r?\n\r?\n/)))?.[1];
  if (!boundary) return [];
  return raw.split(`--${boundary}`).slice(1).flatMap((chunk) => {
    const split = /\r?\n\r?\n/.exec(chunk);
    if (!split) return [];
    const head = chunk.slice(0, split.index);
    const id = header(head, "Content-ID").replace(/^<|>$/g, "");
    const names = [header(head, "Content-Location"), id ? `cid:${id}` : ""].filter(Boolean);
    const body = chunk.slice(split.index + split[0].length).replace(/\r?\n$/, "");
    return [{ type: header(head, "Content-Type").split(";")[0]!.trim().toLowerCase(), names, body: decode(body, header(head, "Content-Transfer-Encoding").toLowerCase()) }];
  });
}

const QUOTES = [['"', '"'], ["'", "'"], ["(", ")"], ["&quot;", "&quot;"]] as const;

const CLOSE = new Map<string, string>(QUOTES);

const QUOTE_MARK = /["'()]|&quot;/g;

const WEB_LINK = /<link\b[^>]*\bhref=["']https?:[^>]*>/gi;

function spellings(name: string): string[] {
  return name.includes("&") ? [name, name.replace(/&/g, "&amp;")] : [name];
}

function marked(text: string): boolean {
  return text.search(QUOTE_MARK) >= 0;
}

export function mhtmlPage(mhtml: Buffer): string | undefined {
  const all = parts(mhtml);
  const main = all[0];
  if (main?.type !== "text/html") return undefined;
  const named = new Map<string, Part[]>();
  for (const part of all) {
    for (const name of part.names.flatMap(spellings)) {
      const sharing = named.get(name);
      if (sharing) sharing.push(part); else named.set(name, [part]);
    }
  }
  const replacementsInteract = [...named.keys()].some((name) => marked(name) || name.includes(";base64,")) || all.some((part) => marked(`${part.type};`));
  const looped = (part: Part, within: readonly Part[]): string => {
    let text = part.body.toString("utf8");
    for (const other of all) {
      if (other === part || within.includes(other)) continue;
      let uri: string | undefined;
      for (const name of other.names.flatMap(spellings)) {
        for (const [open, close] of QUOTES) {
          const quoted = `${open}${name}${close}`;
          if (!text.includes(quoted)) continue;
          uri ??= dataUri(other, [...within, part]);
          text = text.split(quoted).join(`${open}${uri}${close}`);
        }
      }
    }
    return text;
  };
  const scanned = (part: Part, within: readonly Part[]): string => {
    const source = part.body.toString("utf8");
    const uris = new Map<Part, string>();
    const chunks: string[] = [];
    let kept = 0;
    let opened: RegExpExecArray | undefined;
    let sharedWithFirst: { name: string; close: number } | undefined;
    for (const mark of source.matchAll(QUOTE_MARK)) {
      const open = opened;
      opened = mark;
      if (!open || CLOSE.get(open[0]) !== mark[0]) continue;
      const from = open.index + open[0].length;
      const name = source.slice(from, mark.index);
      const second = sharedWithFirst?.close === open.index && sharedWithFirst.name === name;
      const other = named.get(name)?.filter((candidate) => candidate !== part && !within.includes(candidate))[second ? 1 : 0];
      if (!other) continue;
      const uri = uris.get(other) ?? dataUri(other, [...within, part]);
      uris.set(other, uri);
      chunks.push(source.slice(kept, from), uri);
      kept = mark.index;
      sharedWithFirst = second ? undefined : { name, close: kept };
    }
    chunks.push(source.slice(kept));
    return chunks.join("");
  };
  const inlined = (part: Part, within: readonly Part[]): string => {
    const text = (replacementsInteract ? looped : scanned)(part, within);
    return part.type === "text/html" ? text.replace(WEB_LINK, "") : text;
  };
  const dataUri = (part: Part, within: readonly Part[]): string => {
    const text = part.type === "text/html" || part.type === "text/css";
    const body = text ? Buffer.from(inlined(part, within)) : part.body;
    return `data:${part.type}${text ? ";charset=utf-8" : ""};base64,${body.toString("base64")}`;
  };
  return inlined(main, []);
}
