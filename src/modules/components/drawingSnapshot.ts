/** Static export of our rendered SVG. Only raster pixels enter the note. */
export interface DrawingSnapshot {
  caption: string;
  width: number;
  height: number;
  png: () => Promise<Blob>;
}

const inks: Record<string, string> = {
  ink: "#1f2937",
  blue: "#2559ba",
  teal: "#00796c",
  amber: "#a35009",
  rose: "#ba3156",
  violet: "#7446b9",
};

export function snapshotDrawing(view: Element): DrawingSnapshot {
  const doc = view.ownerDocument;
  const win = doc.defaultView;
  const original = view.querySelector(".pp-drawing-stage svg");
  const viewBox = original?.getAttribute("viewBox");
  if (!win || !original || !viewBox)
    throw new Error("The drawing view is no longer available.");
  const svg = original.cloneNode(true) as SVGSVGElement;
  // The pen is an ephemeral overlay, even if the enlarged view is open.
  for (const mark of Array.from(
    svg.querySelectorAll("[data-pp-pen]"),
  ) as Element[])
    mark.remove();
  const [, , vw, vh] = viewBox
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const scale = Math.min(1280 / vw, 1280 / vh);
  const width = Math.max(1, Math.round(scale * vw));
  const height = Math.max(1, Math.round(scale * vh));
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.removeAttribute("style");
  svg.setAttribute("font-family", "system-ui, sans-serif");
  svg.setAttribute("color", inks.ink);
  for (const el of Array.from(
    svg.querySelectorAll("[fill],[stroke]"),
  ) as Element[]) {
    for (const name of ["fill", "stroke"]) {
      const ink = /^var\(--pp-draw-([a-z]+)\)$/.exec(
        el.getAttribute(name) ?? "",
      )?.[1];
      if (ink && inks[ink]) el.setAttribute(name, inks[ink]);
    }
  }
  const controls = (
    Array.from(view.querySelectorAll(".pp-drawing-controls input")) as Element[]
  ).map((slider) =>
    [
      slider.getAttribute("aria-label"),
      slider.getAttribute("aria-valuetext"),
    ].join(" = "),
  );
  const caption = [svg.getAttribute("aria-label"), ...controls]
    .filter(Boolean)
    .join(" · ");
  const xml = new win.XMLSerializer().serializeToString(svg);
  const png = async () => {
    const image = new win.Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () =>
        reject(
          new Error("Could not render the drawing. Try saving just the text."),
        );
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
    });
    const canvas = doc.createElementNS(
      "http://www.w3.org/1999/xhtml",
      "canvas",
    ) as HTMLCanvasElement;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Cannot render this drawing to a canvas.");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    return new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob
            ? resolve(blob)
            : reject(new Error("Could not export the drawing.")),
        "image/png",
      ),
    );
  };
  return { width, height, caption, png };
}
