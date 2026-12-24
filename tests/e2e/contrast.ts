import type { Page } from "@playwright/test";

/**
 * Kontras terendah (rasio WCAG; alfa dikomposit terhadap latar efektif) di antara teks yang TERLIHAT di bawah `root`. Logika sama dengan pemeriksaan di ui-theme-dashboard.spec.ts;
 * dipisahkan agar spesifikasi lain (mis. dialog catatan tinjauan settlement, R7-E8) dapat memeriksa elemen barunya pada tema terang dan gelap.
 */
export async function worstContrast(page: Page, root = "main"): Promise<{ text: string; ratio: number } | undefined> {
  return page.evaluate((scope) => {
    type RGBA = [number, number, number, number];
    const cv = document.createElement("canvas"); cv.width = cv.height = 1;
    const g = cv.getContext("2d", { willReadFrequently: true })!;
    const rgba = (c: string): RGBA => { g.clearRect(0, 0, 1, 1); g.fillStyle = "#000"; g.fillStyle = c; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0]!, d[1]!, d[2]!, d[3]! / 255]; };
    const over = (top: RGBA, bottom: RGBA): RGBA => { const a = top[3] + bottom[3] * (1 - top[3]); return a === 0 ? [0, 0, 0, 0] : [0, 1, 2].map((i) => (top[i]! * top[3] + bottom[i]! * bottom[3] * (1 - top[3])) / a).concat(a) as RGBA; };
    const lum = ([r, gg, b]: RGBA) => { const f = (v: number) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(gg) + 0.0722 * f(b); };
    const effectiveBg = (el: Element): RGBA => {
      const layers: RGBA[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] === 1) break; }
      return layers.reduceRight<RGBA>((acc, l) => over(l, acc), rgba(getComputedStyle(document.body).backgroundColor));
    };
    const tags = ["h1", "h2", "td", "th", "label", "input", "select", "textarea", "button", "a", "p", "span", "li", "summary", "strong", "dt", "dd"];
    const out: { text: string; ratio: number }[] = [];
    for (const el of document.querySelectorAll(tags.map((t) => `${scope} ${t}`).join(", "))) {
      const h = el as HTMLElement;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
      if (!own || !h.offsetParent || getComputedStyle(h).visibility === "hidden") continue;
      const bg = effectiveBg(el);
      const fg = over(rgba(getComputedStyle(el).color), bg);
      const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
      out.push({ text: el.textContent!.trim().slice(0, 30), ratio: (hi! + 0.05) / (lo! + 0.05) });
    }
    return out.sort((x, y) => x.ratio - y.ratio)[0];
  }, root);
}
