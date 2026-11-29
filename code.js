const CONTAINERS = new Set(["FRAME", "GROUP", "COMPONENT", "INSTANCE"]);
const NAMESPACE = "FigmaExports";
const TOLERANCE = 0.01;
const HORIZONTAL_TEXT = { LEFT: "Left", CENTER: "Center", RIGHT: "Right", JUSTIFIED: "Justify" };
const VERTICAL_TEXT = { CENTER: "Center", BOTTOM: "Bottom" };
const DECORATIONS = { UNDERLINE: "Underline", STRIKETHROUGH: "Strikethrough" };
const XAML_NAMESPACE = "http://schemas.microsoft.com/winfx/2006/xaml";
const TARGETS = {
  avalonia: {
    name: "Avalonia", extension: ".axaml", namespace: "https://github.com/avaloniaui",
    import: "using Avalonia.Controls;\nusing Avalonia.Markup.Xaml;",
    initialize: "AvaloniaXamlLoader.Load(this);", resource: "AvaloniaResource", mapping: "using:"
  },
  wpf: {
    name: "WPF", extension: ".xaml", namespace: "http://schemas.microsoft.com/winfx/2006/xaml/presentation",
    import: "using System.Windows.Controls;",
    initialize: "InitializeComponent();", resource: "Resource", mapping: "clr-namespace:"
  }
};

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

function stackPanel(node, children, wpf) {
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
    Spacing: wpf ? undefined : number(gap),
    Margin: horizontal ? margin(start, 0) : margin(0, start),
    HorizontalAlignment: "Left",
    VerticalAlignment: "Top"
  }, children.map((child, index) => atPosition(child, {
    HorizontalAlignment: "Left",
    VerticalAlignment: "Top",
    Margin: horizontal ? margin(wpf && index ? gap : 0, child.box.y)
      : margin(child.box.x, wpf && index ? gap : 0)
  })));
}

function textVisual(node, fill, wpf) {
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
    if (!wpf) attributes.MaxLines = node.maxLines > 0 ? node.maxLines : undefined;
  }
  if (wpf) {
    delete attributes.LetterSpacing;
    if (node.fontName.family === "Inter") attributes.FontFamily = "Inter, Segoe UI";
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
    const stack = stackPanel(node, converted, context.wpf);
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
    visual = textVisual(node, fill, context.wpf);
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

function viewName(name) {
  const stem = identifier(name);
  return stem.endsWith("View") ? stem : stem + "View";
}

function reserveName(name, used) {
  let unique = name;
  for (let index = 2; used.has(unique.toLowerCase()); index += 1) unique = name + index;
  used.add(unique.toLowerCase());
  return unique;
}

function isFrame(node) {
  return node?.type === "FRAME" && visible(node) && node.width > 0 && node.height > 0;
}

function absoluteBox(node) {
  if (node.absoluteBoundingBox) return node.absoluteBoundingBox;
  const transform = node.absoluteTransform;
  return transform ? { ...bounds(node), x: transform[0][2], y: transform[1][2] } : bounds(node);
}

function intersection(first, second) {
  const x = Math.max(first.x, second.x);
  const y = Math.max(first.y, second.y);
  const width = Math.min(first.x + first.width, second.x + second.width) - x;
  const height = Math.min(first.y + first.height, second.y + second.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

function prototypeReactions(frame, notes) {
  const reactions = [];
  let hasMotion = false;
  function visit(node, clip, parentPath) {
    if (!visible(node) || !clip) return;
    const path = describe(node, parentPath);
    const box = intersection(absoluteBox(node), clip);
    hasMotion ||= Boolean(node.animationStyles?.length || node.manualKeyframeTracks?.length);
    for (const reaction of node.reactions || []) {
      const actions = reaction.actions?.length ? reaction.actions : reaction.action ? [reaction.action] : [];
      if (!actions.length) continue;
      const trigger = reaction.trigger?.type;
      if (trigger !== "ON_CLICK" && trigger !== "AFTER_TIMEOUT") {
        notes.push(`Skipped ${path}: ${trigger || "missing trigger"}.`);
      } else if (trigger === "ON_CLICK" && !box) {
        notes.push(`Skipped ${path}: its click area is outside the visible frame.`);
      } else {
        reactions.push({ node, path, box, actions, trigger: reaction.trigger });
      }
    }
    const children = node.children || [];
    const order = node.itemReverseZIndex ? children.slice().reverse() : children;
    for (const child of order) visit(child, node.clipsContent ? box : clip, path);
  }
  visit(frame, absoluteBox(frame), "");
  if (hasMotion) notes.push(`Motion timelines in ${frame.name} are exported as static layers.`);
  return reactions;
}

const TRANSITIONS = {
  DISSOLVE: "Fade", MOVE_IN: "MoveIn", MOVE_OUT: "MoveOut", PUSH: "Push",
  SLIDE_IN: "SlideIn", SLIDE_OUT: "SlideOut"
};
const DIRECTIONS = { LEFT: [-1, 0], RIGHT: [1, 0], TOP: [0, -1], BOTTOM: [0, 1] };
const EASINGS = { LINEAR: "Linear", EASE_IN: "In", EASE_OUT: "Out", EASE_IN_AND_OUT: "InOut" };

function prototypeTransition(transition, path, notes) {
  if (!transition || !Number.isFinite(transition.duration) || transition.duration <= 0) {
    return { effect: "Instant", x: 0, y: 0, duration: 0, easing: "Linear" };
  }
  const effect = TRANSITIONS[transition.type] || "Fade";
  if (!TRANSITIONS[transition.type]) notes.push(`${path}: ${transition.type} uses Dissolve.`);
  if (transition.matchLayers) notes.push(`${path}: matching-layer animation is omitted.`);
  const [x, y] = DIRECTIONS[transition.direction] || [1, 0];
  const easing = EASINGS[transition.easing?.type] || "InOut";
  if (transition.easing?.type && !EASINGS[transition.easing.type]) {
    notes.push(`${path}: ${transition.easing.type} uses Ease In and Out.`);
  }
  return { effect, x, y, duration: Math.round(Math.min(10, transition.duration) * 1000), easing };
}

async function discoverPrototype(start, notes) {
  const screens = [{ node: start, links: [] }];
  const indices = new Map([[start.id, 0]]);
  for (let index = 0; index < screens.length; index += 1) {
    const screen = screens[index];
    const clicked = new Set();
    const reactions = prototypeReactions(screen.node, notes);
    const delayed = reactions.filter(item => item.trigger.type === "AFTER_TIMEOUT")
      .sort((a, b) => a.trigger.timeout - b.trigger.timeout);
    if (delayed.length > 1) notes.push(`${screen.node.name}: only the first usable timed link is exported.`);
    for (const reaction of [...reactions.filter(item => item.trigger.type === "ON_CLICK"), ...delayed]) {
      const { node, path, box, trigger, actions } = reaction;
      if (trigger.type === "ON_CLICK" && clicked.has(node.id)) {
        notes.push(`Skipped ${path}: this layer already has a click link.`);
        continue;
      }
      // Chained variable/conditional actions can change the route; do not guess their outcome.
      const [action] = actions;
      if (actions.length !== 1 || !action || (action.type !== "BACK"
          && (action.type !== "NODE" || action.navigation !== "NAVIGATE"))) {
        notes.push(`Skipped ${path}: use a single Navigate to or Back action.`);
        continue;
      }
      let destination = -1;
      if (action.type === "NODE") {
        if (!action.destinationId || action.destinationId === screen.node.id) {
          notes.push(`Skipped ${path}: choose a different destination frame.`);
          continue;
        }
        destination = indices.get(action.destinationId);
        if (destination === undefined) {
          let target;
          try {
            target = await figma.getNodeByIdAsync(action.destinationId);
          } catch (error) {
            notes.push(`Skipped ${path}: Figma could not open the destination (${error.message || error}).`);
            continue;
          }
          if (!isFrame(target)) {
            notes.push(`Skipped ${path}: the destination is not a visible frame.`);
            continue;
          }
          destination = screens.length;
          indices.set(action.destinationId, destination);
          screens.push({ node: target, links: [] });
        }
      }
      const timed = trigger.type === "AFTER_TIMEOUT";
      const delay = Number.isFinite(trigger.timeout) ? Math.round(trigger.timeout) : 0;
      screen.links.push({
        target: destination,
        source: path,
        box: timed ? null : box,
        hotspot: timed ? null : `PrototypeLink${screen.links.length + 1}`,
        delay: timed ? Math.max(1, Math.min(2147483647, delay)) : 0,
        label: node.name,
        ...prototypeTransition(action.transition, path, notes)
      });
      if (timed) break;
      clicked.add(node.id);
    }
  }
  return screens;
}

function hotspotLayer(link, origin) {
  return element("Button", {
    "x:Name": link.hotspot, ...dimensions(link.box),
    "Canvas.Left": number(link.box.x - origin.x), "Canvas.Top": number(link.box.y - origin.y),
    "AutomationProperties.Name": literal(link.label), Cursor: "Hand"
  }, [element("Button.Template", {}, [
    element("ControlTemplate", { TargetType: "{x:Type Button}" }, [
      element("Border", { Background: "Transparent" })
    ])
  ])]);
}

async function exportScreen(screen, target, files, notes) {
  const { node, className, links } = screen;
  const wpf = target === TARGETS.wpf;
  const context = { className, assets: [], notes, wpf };
  const layer = await convertLayer(node, null, context);
  screen.size = layer.box;
  const content = [atPosition(layer)];
  const clickable = links.filter(link => link.hotspot);
  if (clickable.length) {
    const origin = layer.visual.tag === "Image" && node.absoluteRenderBounds
      ? node.absoluteRenderBounds : absoluteBox(node);
    content.push(element("Canvas", {}, clickable.map(link => hotspotLayer(link, origin))));
  }
  const root = element("UserControl", {
    xmlns: target.namespace,
    "xmlns:x": XAML_NAMESPACE,
    "x:Class": `${NAMESPACE}.${className}`,
    ...dimensions(layer.box)
  }, clickable.length ? [element("Grid", { ClipToBounds: "True" }, content)] : content);
  files.push(
    { name: className + target.extension, text: writeXml(root) + "\n" },
    {
      name: className + target.extension + ".cs",
      text: `${target.import}\n\nnamespace ${NAMESPACE};\n\n`
        + `public partial class ${className} : UserControl\n{\n`
        + `    public ${className}()\n    {\n        ${target.initialize}\n    }\n}\n`
    },
    ...context.assets
  );
  return context.assets.length;
}

function exportInstructions(node, target, name, assetCount, notes, screens) {
  const resource = target.resource;
  const mapping = screens.flatMap(screen => screen.links.map(link => {
    const destination = link.target < 0 ? "Back" : screens[link.target].className;
    const trigger = link.hotspot ? "Click" : `After ${link.delay} ms`;
    return `${screen.className} → ${destination} (${trigger}, ${link.effect}, ${link.duration} ms)\n  ${link.source}`;
  }));
  return `Figma to ${target.name}\n${node.name}\n\n`
    + "Extract all files together into a FigmaExports folder beside your project's .csproj.\n\n"
    + (assetCount ? `If the .csproj doesn't already include these PNGs as ${target.name} resources, add this once:\n\n`
      + `  <ItemGroup>\n    <${resource} Include="FigmaExports/**/*.png" />\n  </ItemGroup>\n\n`
      + "Expand an existing narrower FigmaExports rule to this pattern to avoid duplicate entries.\n\n" : "")
    + `On your host view's root, declare xmlns:figma="${target.mapping}${NAMESPACE}".\n`
    + `Place <figma:${name} /> where the export should appear.\n\n`
    + (mapping.length ? `Prototype routes\n${mapping.join("\n")}\n\n` : "")
    + "The export uses measured sizes. Ensure the design's fonts are available to the app.\n"
    + (notes.length ? "\nConversion notes\n" + notes.join("\n") + "\n" : "");
}

async function createExport(node, { framework, prototype } = {}) {
  const target = framework === "wpf" ? TARGETS.wpf : TARGETS.avalonia;
  if (prototype && !isFrame(node)) throw new Error("Select the starting frame to include prototype links.");
  const notes = [];
  const files = [];
  const screens = prototype ? await discoverPrototype(node, notes) : [{ node, links: [] }];
  const linked = screens.some(screen => screen.links.length);
  if (prototype && !linked) notes.unshift("No supported prototype links were found. Exported the starting frame.");
  const usedNames = new Set();
  for (const screen of screens) screen.className = reserveName(viewName(screen.node.name), usedNames);
  const name = linked ? reserveName(identifier(node.name) + "PrototypeView", usedNames) : screens[0].className;
  let assetCount = 0;
  for (const screen of screens) assetCount += await exportScreen(screen, target, files, notes);
  if (linked) files.push({ name: name + ".cs", text: prototypeHost(name, target, screens) });
  files.push({ name: name + ".export.txt", text: exportInstructions(node, target, name, assetCount, notes, screens) });
  return { name, assetCount, screenCount: screens.length, linked, extension: target.extension, notes, files };
}

function prototypeHost(name, target, screens) {
  const wpf = target === TARGETS.wpf;
  const api = wpf ? "System.Windows" : "Avalonia";
  const screenDefinitions = screens.map(screen => {
    const routes = screen.links.map(link =>
      `            new Route(${link.hotspot ? JSON.stringify(link.hotspot) : "null"}, ${link.target}, ${link.delay}, `
      + `TransitionKind.${link.effect}, ${link.x}, ${link.y}, ${link.duration}, Curve.${link.easing}),`).join("\n");
    return `        new(static () => new ${screen.className}(), new Route[]\n        {\n${routes}\n        }),`;
  }).join("\n");
  const findButton = wpf ? "view.FindName(route.Hotspot) as Button" : "view.FindControl<Button>(route.Hotspot)";
  const width = number(Math.max(...screens.map(screen => screen.size.width)));
  const height = number(Math.max(...screens.map(screen => screen.size.height)));
  return `#nullable enable
using System;
using System.Collections.Generic;
using System.Diagnostics;
using ${wpf ? "System.Windows" : "Avalonia.Layout"};
using ${api}.Controls;
using ${api}.Media;
using ${api}.Threading;

namespace ${NAMESPACE};

public sealed class ${name} : UserControl
{
    private enum TransitionKind { Instant, Fade, MoveIn, MoveOut, Push, SlideIn, SlideOut }
    private enum Curve { Linear, In, Out, InOut }
    private sealed record Route(string? Hotspot, int Destination, int Delay, TransitionKind Kind,
        int X, int Y, int Duration, Curve Curve);
    private sealed record Screen(Func<UserControl> Create, Route[] Routes);

    private readonly Screen[] _screens =
    {
${screenDefinitions}
    };

    private readonly Grid _stage = new() { ClipToBounds = true };
    private readonly Stack<int> _history = new();
    private readonly DispatcherTimer _animation = new() { Interval = TimeSpan.FromMilliseconds(16) };
    private readonly DispatcherTimer _delay = new();
    private readonly Stopwatch _clock = new();
    private Grid _current;
    private Grid? _outgoing;
    private Route? _waiting;
    private Action? _draw;
    private int _index;
    private bool _loaded;

    public ${name}()
    {
        Width = ${width};
        Height = ${height};
        Content = _stage;
        _current = BuildScreen(0);
        _stage.Children.Add(_current);
        _animation.Tick += (_, _) => _draw?.Invoke();
        _delay.Tick += (_, _) =>
        {
            var route = _waiting;
            StopDelay();
            if (route is not null) Follow(route);
        };
        Loaded += (_, _) =>
        {
            _loaded = true;
            ScheduleDelay();
        };
        Unloaded += (_, _) =>
        {
            _loaded = false;
            StopDelay();
            FinishTransition();
        };
    }

    private Grid BuildScreen(int index)
    {
        var screen = _screens[index];
        var view = screen.Create();
        var layer = new Grid
        {
            HorizontalAlignment = HorizontalAlignment.Left,
            VerticalAlignment = VerticalAlignment.Top,
            RenderTransform = new TranslateTransform()
        };
        layer.Children.Add(view);
        foreach (var route in screen.Routes)
        {
            if (route.Hotspot is null) continue;
            var button = ${findButton};
            if (button is not null)
            {
                button.Click += (_, _) =>
                {
                    if (ReferenceEquals(layer, _current)) Follow(route);
                };
            }
        }
        return layer;
    }

    private void StopDelay()
    {
        _delay.Stop();
        _waiting = null;
    }

    private void ScheduleDelay()
    {
        StopDelay();
        if (!_loaded) return;
        foreach (var route in _screens[_index].Routes)
        {
            if (route.Delay <= 0 || (route.Destination < 0 && _history.Count == 0)) continue;
            _waiting = route;
            _delay.Interval = TimeSpan.FromMilliseconds(route.Delay);
            _delay.Start();
            return;
        }
    }

    private void Follow(Route route)
    {
        if (_animation.IsEnabled || (route.Destination < 0 && _history.Count == 0)) return;
        int next = route.Destination < 0 ? _history.Peek() : route.Destination;
        if (next == _index) return;

        var incoming = BuildScreen(next);
        StopDelay();
        if (route.Destination < 0) _history.Pop();
        else _history.Push(_index);
        _index = next;
        var outgoing = _current;
        _outgoing = outgoing;
        _current = incoming;

        if (route.Kind is TransitionKind.MoveOut or TransitionKind.SlideOut) _stage.Children.Insert(0, incoming);
        else _stage.Children.Add(incoming);

        if (route.Duration <= 0 || route.Kind == TransitionKind.Instant)
        {
            FinishTransition();
            return;
        }

        Draw(route, outgoing, incoming, 0);
        _clock.Restart();
        _draw = () =>
        {
            double progress = Math.Min(1, _clock.Elapsed.TotalMilliseconds / route.Duration);
            Draw(route, outgoing, incoming, Ease(route.Curve, progress));
            if (progress >= 1) FinishTransition();
        };
        _animation.Start();
    }

    private void FinishTransition()
    {
        _animation.Stop();
        _clock.Stop();
        _draw = null;
        if (_outgoing is not null) _stage.Children.Remove(_outgoing);
        _outgoing = null;
        _current.Opacity = 1;
        Move(_current, 0, 0);
        ScheduleDelay();
    }

    private void Draw(Route route, Grid outgoing, Grid incoming, double progress)
    {
        double x = Width * route.X;
        double y = Height * route.Y;
        double remaining = 1 - progress;
        switch (route.Kind)
        {
            case TransitionKind.Fade:
                incoming.Opacity = progress;
                break;
            case TransitionKind.SlideIn:
                outgoing.Opacity = remaining;
                Move(incoming, x * remaining, y * remaining);
                break;
            case TransitionKind.SlideOut:
                incoming.Opacity = progress;
                Move(outgoing, x * progress, y * progress);
                break;
            case TransitionKind.MoveIn:
                Move(incoming, x * remaining, y * remaining);
                break;
            case TransitionKind.MoveOut:
                Move(outgoing, x * progress, y * progress);
                break;
            case TransitionKind.Push:
                Move(incoming, x * remaining, y * remaining);
                Move(outgoing, -x * progress, -y * progress);
                break;
        }
    }

    private static void Move(Grid layer, double x, double y)
    {
        if (layer.RenderTransform is TranslateTransform transform)
        {
            transform.X = x;
            transform.Y = y;
        }
    }

    private static double Ease(Curve curve, double value) => curve switch
    {
        Curve.In => value * value,
        Curve.Out => value * (2 - value),
        Curve.InOut => value * value * (3 - 2 * value),
        _ => value
    };
}
`;
}

figma.showUI(__html__, { width: 400, height: 455, themeColors: true });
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
    figma.ui.postMessage({ type: "exported", result: await createExport(node, message) });
  } catch (error) {
    figma.ui.postMessage({ type: "error", message: String(error.message || error) });
  } finally {
    exporting = false;
  }
};
publishSelection();
