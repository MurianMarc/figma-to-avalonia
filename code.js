const CONTAINERS = new Set(["FRAME", "GROUP", "COMPONENT", "INSTANCE"]);
const NAMESPACE = "FigmaExports";
const TOLERANCE = 0.01;
const HORIZONTAL_TEXT = { LEFT: "Left", CENTER: "Center", RIGHT: "Right", JUSTIFIED: "Justify" };
const VERTICAL_TEXT = { CENTER: "Center", BOTTOM: "Bottom" };
const DECORATIONS = { UNDERLINE: "Underline", STRIKETHROUGH: "Strikethrough" };

function near(a, b = 0, tolerance = TOLERANCE) {
  return Math.abs(a - b) <= tolerance;
}

function number(value) {
  return String(Math.round(value * 1000) / 1000);
}

function identifier(name) {
  const words = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").match(/[a-z0-9]+/gi) || [];
  const stem = words.map(word => word[0].toUpperCase() + word.slice(1)).join("").slice(0, 56);
  return /^[A-Z]/.test(stem) ? stem : "Figma" + stem;
}

function escapeXml(value) {
  const replacements = {
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;",
    "\n": "&#xA;", "\r": "&#xD;", "\t": "&#x9;"
  };
  let result = "";
  for (const character of String(value)) {
    const code = character.codePointAt(0);
    if (replacements[character]) {
      result += replacements[character];
    } else if (code >= 0x20 && (code < 0xd800 || code > 0xdfff) && code !== 0xfffe && code !== 0xffff) {
      result += character;
    }
  }
  return result;
}

function literal(value) {
  return value.trimStart().startsWith("{") ? "{}" + value : value;
}

function element(tag, attributes = {}, children = []) {
  return { tag, attributes, children };
}

function writeXml({ tag, attributes, children }, depth = 0) {
  const indent = "  ".repeat(depth);
  const attrs = Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ` ${key}="${escapeXml(value)}"`)
    .join("");
  if (!children.length) return `${indent}<${tag}${attrs} />`;
  const body = children.map(child => writeXml(child, depth + 1)).join("\n");
  return `${indent}<${tag}${attrs}>\n${body}\n${indent}</${tag}>`;
}

function visible(paint) {
  return paint.visible !== false && paint.opacity !== 0;
}

// undefined means no visible paint. null means a paint this exporter cannot represent.
function solidBrush(paints) {
  if (paints === undefined) return undefined;
  if (!Array.isArray(paints)) return null;
  const active = paints.filter(visible);
  if (!active.length) return undefined;
  const paint = active[0];
  if (active.length !== 1 || paint.type !== "SOLID" || requiresBackdrop(paint)) return null;
  const { r, g, b } = paint.color;
  const hex = channel => Math.round(Math.max(0, Math.min(1, channel)) * 255)
    .toString(16).padStart(2, "0").toUpperCase();
  return "#" + hex(paint.opacity ?? 1) + hex(r) + hex(g) + hex(b);
}

function requiresBackdrop(node) {
  return (node.blendMode && node.blendMode !== "NORMAL" && node.blendMode !== "PASS_THROUGH")
    || (node.effects || []).some(effect => visible(effect) && effect.type === "BACKGROUND_BLUR")
    || (Array.isArray(node.fills) && node.fills.some(paint => visible(paint) && requiresBackdrop(paint)))
    || (Array.isArray(node.strokes) && node.strokes.some(paint => visible(paint) && requiresBackdrop(paint)));
}

function isTranslation(transform) {
  if (!transform) return true;
  const [first, second] = transform;
  const epsilon = 1e-6;
  return near(first[0], 1, epsilon) && near(second[1], 1, epsilon)
    && near(first[1], 0, epsilon) && near(second[0], 0, epsilon);
}

function bounds(node, parent) {
  let { x, y } = node;
  if (parent?.type === "GROUP" && node.relativeTransform && parent.relativeTransform) {
    // A group and its children report their transforms in the same containing frame.
    x = node.relativeTransform[0][2] - parent.relativeTransform[0][2];
    y = node.relativeTransform[1][2] - parent.relativeTransform[1][2];
  }
  return { x, y, width: node.width, height: node.height };
}

function dimensions(box) {
  return { Width: number(box.width), Height: number(box.height) };
}

function atPosition(layer, position = {}) {
  const { visual, box } = layer;
  return element(visual.tag, { ...dimensions(box), ...position, ...visual.attributes }, visual.children);
}

function opacity(node) {
  return Number.isFinite(node.opacity) && node.opacity !== 1 ? number(node.opacity) : undefined;
}

function describe(node, parentPath = "") {
  return parentPath ? parentPath + " / " + node.name : node.name;
}

function cornerRadii(node) {
  const uniform = node.cornerRadius;
  if (Number.isFinite(uniform)) return [uniform, uniform, uniform, uniform];
  return ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"]
    .map(property => node[property] || 0);
}

function cornerClip(width, height, radii) {
  const [tl, tr, br, bl] = radii.map(radius => Math.min(radius, width / 2, height / 2));
  const point = (x, y) => `${number(x)},${number(y)}`;
  const line = (x, y) => "L " + point(x, y);
  const arc = (radius, x, y) => radius
    ? `A ${point(radius, radius)} 0 0 1 ${point(x, y)}`
    : line(x, y);
  return [
    "M " + point(tl, 0), line(width - tr, 0), arc(tr, width, tr),
    line(width, height - br), arc(br, width - br, height),
    line(bl, height), arc(bl, 0, height - bl),
    line(0, tl), arc(tl, tl, 0), "Z"
  ].join(" ");
}

function strokeThickness(node) {
  if (Number.isFinite(node.strokeWeight)) return number(node.strokeWeight);
  const sides = ["strokeLeftWeight", "strokeTopWeight", "strokeRightWeight", "strokeBottomWeight"];
  return sides.map(side => number(node[side])).join(",");
}

function borderAppearance(node, fill, stroke, radii) {
  return {
    Background: fill,
    CornerRadius: radii.some(Boolean) ? radii.map(number).join(",") : undefined,
    BorderBrush: stroke,
    BorderThickness: stroke ? strokeThickness(node) : undefined
  };
}

function supportedStroke(node) {
  return node.strokeAlign === "INSIDE" && !node.dashPattern?.length
    && (Number.isFinite(node.strokeWeight) || ["Left", "Top", "Right", "Bottom"]
      .every(side => Number.isFinite(node[`stroke${side}Weight`])));
}

function forCanvas(child) {
  return atPosition(child, { "Canvas.Left": number(child.box.x), "Canvas.Top": number(child.box.y) });
}

function stackPanel(node, children) {
  if (!children.length || (node.layoutMode !== "HORIZONTAL" && node.layoutMode !== "VERTICAL")) return;
  const gap = node.itemSpacing;
  if (!Number.isFinite(gap) || gap < 0 || node.layoutWrap === "WRAP" || node.itemReverseZIndex) return;
  const horizontal = node.layoutMode === "HORIZONTAL";
  const main = horizontal ? "x" : "y";
  const cross = horizontal ? "y" : "x";
  const mainSize = horizontal ? "width" : "height";
  const crossSize = horizontal ? "height" : "width";
  const start = children[0].box[main];
  let next = start;
  for (const child of children) {
    const { box } = child;
    if (child.outOfFlow || box.x < 0 || box.y < 0 || !near(box[main], next)
        || box[main] + box[mainSize] > node[mainSize] + TOLERANCE
        || box[cross] + box[crossSize] > node[crossSize] + TOLERANCE) return;
    next += box[mainSize] + gap;
  }
  const margin = (left, top) => [number(left), number(top), 0, 0].join(",");
  return element("StackPanel", {
    Orientation: horizontal ? "Horizontal" : "Vertical",
    Spacing: number(gap),
    Margin: horizontal ? margin(start, 0) : margin(0, start),
    HorizontalAlignment: "Left",
    VerticalAlignment: "Top"
  }, children.map(child => atPosition(child, {
    HorizontalAlignment: "Left",
    VerticalAlignment: "Top",
    Margin: horizontal ? margin(0, child.box.y) : margin(child.box.x, 0)
  })));
}

function textVisual(node, fill) {
  const mixed = [node.fontName, node.fontSize, node.fontWeight, node.letterSpacing, node.lineHeight,
    node.textCase, node.textDecoration, node.paragraphSpacing, node.paragraphIndent]
    .some(value => typeof value === "symbol");
  const list = node.characters.length && node.getRangeListOptions?.(0, node.characters.length);
  if (mixed || !node.fontName || !Number.isFinite(node.fontSize) || node.hasMissingFont
      || (list && list.type !== "NONE") || node.paragraphSpacing || node.paragraphIndent
      || node.hangingPunctuation || node.hangingList || node.leadingTrim === "CAP_HEIGHT"
      || (node.textDecorationStyle && node.textDecorationStyle !== "SOLID")) return;
  let content = node.characters;
  if (node.textCase === "UPPER") content = content.toUpperCase();
  else if (node.textCase === "LOWER") content = content.toLowerCase();
  else if (node.textCase && node.textCase !== "ORIGINAL") return;

  const attributes = {
    Text: literal(content),
    "xml:space": "preserve",
    Foreground: fill || "Transparent",
    FontFamily: literal(node.fontName.family),
    FontSize: number(node.fontSize),
    FontWeight: Number.isFinite(node.fontWeight) ? number(node.fontWeight) : undefined,
    FontStyle: /italic/i.test(node.fontName.style) ? "Italic"
      : /oblique/i.test(node.fontName.style) ? "Oblique" : undefined,
    TextAlignment: HORIZONTAL_TEXT[node.textAlignHorizontal],
    TextWrapping: node.textAutoResize === "WIDTH_AND_HEIGHT" ? "NoWrap" : "Wrap",
    TextDecorations: DECORATIONS[node.textDecoration]
  };
  if (node.letterSpacing?.unit === "PIXELS") attributes.LetterSpacing = number(node.letterSpacing.value);
  if (node.letterSpacing?.unit === "PERCENT") {
    attributes.LetterSpacing = number(node.letterSpacing.value * node.fontSize / 100);
  }
  if (node.lineHeight?.unit === "PIXELS" && node.lineHeight.value > 0) {
    attributes.LineHeight = number(node.lineHeight.value);
  }
  if (node.lineHeight?.unit === "PERCENT" && node.lineHeight.value > 0) {
    attributes.LineHeight = number(node.lineHeight.value * node.fontSize / 100);
  }
  if (node.textTruncation === "ENDING" || node.textAutoResize === "TRUNCATE") {
    attributes.TextTrimming = "CharacterEllipsis";
    attributes.MaxLines = node.maxLines > 0 ? node.maxLines : undefined;
  }
  const alignment = VERTICAL_TEXT[node.textAlignVertical];
  if (alignment) {
    return element("Grid", { Opacity: opacity(node) }, [
      element("TextBlock", { ...attributes, VerticalAlignment: alignment })
    ]);
  }
  return element("TextBlock", { ...attributes, Opacity: opacity(node) });
}

async function bitmapLayer(node, parent, path, reason, context) {
  const renderBounds = node.absoluteRenderBounds;
  const layoutBounds = bounds(node, parent);
  let box = layoutBounds;
  // PNGs use the rendered bounds, including outward strokes and effects.
  if (renderBounds?.width > 0 && renderBounds?.height > 0 && isTranslation(parent?.absoluteTransform)) {
    const transform = parent?.absoluteTransform;
    box = {
      x: transform ? renderBounds.x - transform[0][2] : 0,
      y: transform ? renderBounds.y - transform[1][2] : 0,
      width: renderBounds.width,
      height: renderBounds.height
    };
  } else if (parent && !isTranslation(parent.absoluteTransform)) {
    context.notes.push(`Check raster positioning under transformed ancestors: ${path}`);
  }

  let bytes;
  try {
    bytes = await node.exportAsync({ format: "PNG", colorProfile: "SRGB" });
    if (!bytes?.length) throw new Error("Figma returned an empty image.");
  } catch (error) {
    throw new Error(`Figma could not export "${path}" as PNG. ${error.message || error}`);
  }
  const file = `${context.className}.Assets/${context.assets.length + 1}-${identifier(node.name)}.png`;
  context.assets.push({ name: file, data: bytes });
  context.notes.push(`PNG: ${path} (${reason})`);
  const outOfFlow = node.layoutPositioning === "ABSOLUTE"
    || Object.keys(box).some(key => !near(box[key], layoutBounds[key]));
  return { visual: element("Image", { Source: file, Stretch: "Fill" }), box, outOfFlow };
}

async function convertLayer(node, parent, context, parentPath = "") {
  const path = describe(node, parentPath);
  const rasterize = reason => bitmapLayer(node, parent, path, reason, context);
  if (!isTranslation(node.relativeTransform) || (node.transform3d && node.transform3d.type !== "NONE")
      || requiresBackdrop(node) || node.isMask
      || (node.effects || []).some(visible)) return rasterize("transform, blend, mask, or effect");
  const fill = solidBrush(node.fills);
  const stroke = solidBrush(node.strokes);
  if (fill === null || stroke === null) return rasterize("image, gradient, or layered paint");
  if (stroke && !supportedStroke(node)) return rasterize("stroke geometry");
  const radii = cornerRadii(node);
  if (node.cornerSmoothing && radii.some(Boolean)) return rasterize("smoothed corners");

  let visual;
  if (CONTAINERS.has(node.type)) {
    const children = node.children.filter(child => child.visible && child.opacity !== 0);
    if (children.some(child => child.isMask || requiresBackdrop(child))) {
      return rasterize("mask or blend across sibling layers");
    }
    const converted = [];
    for (const child of children) {
      converted.push(await convertLayer(child, node, context, path));
    }
    const stack = stackPanel(node, converted);
    const order = node.itemReverseZIndex ? converted.slice().reverse() : converted;
    const layout = stack || element("Canvas", {}, order.map(forCanvas));
    if (!stack && children.length && node.layoutMode && node.layoutMode !== "NONE") {
      context.notes.push(`Canvas: ${path} (Auto Layout preserved at the exported size)`);
    }
    const clip = node.clipsContent && radii.some(Boolean)
      ? cornerClip(node.width, node.height, radii) : undefined;
    const layers = [];
    if (fill || stroke) layers.push(element("Border", borderAppearance(node, fill, stroke, radii)));
    layers.push(layout);
    visual = element("Grid", {
      Opacity: opacity(node),
      ClipToBounds: node.clipsContent && !clip ? "True" : undefined,
      Clip: clip
    }, layers);
  } else if (node.type === "RECTANGLE") {
    visual = element("Border", { ...borderAppearance(node, fill, stroke, radii), Opacity: opacity(node) });
  } else if (node.type === "ELLIPSE" && !stroke) {
    const arc = node.arcData;
    if (arc && (!near(arc.startingAngle) || !near(arc.endingAngle, 2 * Math.PI) || arc.innerRadius > 0)) {
      return rasterize("partial ellipse");
    }
    visual = element("Ellipse", { Fill: fill, Opacity: opacity(node) });
  } else if (node.type === "TEXT" && !stroke) {
    visual = textVisual(node, fill);
    if (!visual) return rasterize("mixed or unsupported typography");
  } else {
    return rasterize(node.type.toLowerCase().replace(/_/g, " "));
  }
  return { visual, box: bounds(node, parent), outOfFlow: node.layoutPositioning === "ABSOLUTE" };
}

function selectedLayer() {
  const selection = figma.currentPage.selection;
  if (selection.length === 0) {
    return { problem: "Click a frame or layer in Figma’s Layers panel, then try again." };
  }
  if (selection.length > 1) {
    return { problem: `${selection.length} layers are selected. Select just the frame or layer you want to export.` };
  }
  const node = selection[0];
  if (!node.visible) return { problem: `Show “${node.name}” in the Layers panel, then try again.` };
  if (node.opacity === 0) return { problem: `Increase the opacity of “${node.name}”, then try again.` };
  const renderBounds = node.absoluteRenderBounds;
  const hasSize = (node.width > 0 && node.height > 0) || (renderBounds?.width > 0 && renderBounds?.height > 0);
  if (!hasSize || typeof node.exportAsync !== "function") {
    return { problem: `“${node.name}” has no exportable bounds. Select a different frame or layer.` };
  }
  return { node };
}

async function createExport(node) {
  const stem = identifier(node.name);
  const className = stem.endsWith("View") ? stem : stem + "View";
  const context = { className, assets: [], notes: [] };
  const layer = await convertLayer(node, null, context);
  const root = element("UserControl", {
    xmlns: "https://github.com/avaloniaui",
    "xmlns:x": "http://schemas.microsoft.com/winfx/2006/xaml",
    "x:Class": `${NAMESPACE}.${className}`,
    ...dimensions(layer.box)
  }, [atPosition(layer)]);
  const projectInstructions = context.assets.length
    ? 'If your .csproj does not already include these PNGs as Avalonia resources, add this item once:\n\n'
      + '  <ItemGroup>\n    <AvaloniaResource Include="FigmaExports/**/*.png" />\n  </ItemGroup>\n\n'
    : "";
  const files = [
    { name: className + ".axaml", text: writeXml(root) + "\n" },
    {
      name: className + ".axaml.cs",
      text: `using Avalonia.Controls;\nusing Avalonia.Markup.Xaml;\n\nnamespace ${NAMESPACE};\n\n`
        + `public partial class ${className} : UserControl\n{\n`
        + `    public ${className}()\n    {\n        AvaloniaXamlLoader.Load(this);\n    }\n}\n`
    },
    {
      name: className + ".export.txt",
      text: `Figma to Avalonia\n${node.name}\n\n`
        + "Extract all files together into a FigmaExports folder beside your project's .csproj.\n\n"
        + projectInstructions
        + `On your host view's root element, declare xmlns:figma="using:${NAMESPACE}".\n`
        + `Place <figma:${className} /> where the export should appear.\n\n`
        + "The export uses measured sizes. Add your Avalonia commands and bindings, and make\n"
        + "the layout responsive if needed. Ensure the design's fonts are available to the app.\n\n"
        + (context.notes.length ? context.notes.join("\n") + "\n" : "All layers converted to Avalonia markup.\n")
    },
    ...context.assets
  ];
  return { name: className, assetCount: context.assets.length, notes: context.notes, files };
}

figma.showUI(__html__, { width: 400, height: 390, themeColors: true });
let exporting = false;

function publishSelection() {
  const { node, problem } = selectedLayer();
  figma.ui.postMessage({ type: "selection", name: node?.name, problem });
}

figma.on("selectionchange", publishSelection);
figma.ui.onmessage = async message => {
  if (message?.type !== "export" || exporting) return;
  const { node, problem } = selectedLayer();
  if (!node) {
    figma.ui.postMessage({ type: "error", message: problem });
    return;
  }
  exporting = true;
  try {
    figma.ui.postMessage({ type: "preparing", name: node.name });
    figma.ui.postMessage({ type: "exported", result: await createExport(node) });
  } catch (error) {
    figma.ui.postMessage({ type: "error", message: String(error.message || error) });
  } finally {
    exporting = false;
  }
};
publishSelection();
