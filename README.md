# Figma to Avalonia and WPF

A local Figma Desktop plugin for exporting editable C# views, PNG assets, and linked prototype screens. The plugin uses the design you have open and runs without a build step, server, or API token.

## Install or update

1. Download or clone this repository. Keep `manifest.json`, `code.js`, and `ui.html` together.
2. In Figma Desktop, open a Design file and choose **Plugins → Development → Import plugin from manifest**. Select `manifest.json`.
3. If the plugin is already installed, replace `code.js` and `ui.html` in its existing folder, then close and rerun **Figma to Avalonia**. Keep the existing manifest if you assigned your own plugin ID.

If Figma requires a generated plugin ID, create a local **Figma Design** plugin from **Plugins → Development → New plugin**, select **Custom UI**, then copy its generated `id` into this plugin's manifest.

## Export a linked prototype

1. Create two or more frames in a Figma Design file.
2. Select a button or another layer in the first frame. In **Prototype**, add **On click → Navigate to**, pick the destination frame, and choose an animation such as **Dissolve** or **Push**. For automatic navigation, use **After delay** on a frame. Add **Back** to a return button if you want it to use navigation history.
3. Select the starting frame in the **Layers** panel and run **Figma to Avalonia**. Choose **WPF** or **Avalonia**, check **Include linked frames and transitions**, then click **Prepare export → Download ZIP**.
4. Extract the ZIP into a folder named `FigmaExports` beside your app's `.csproj`. Read the included `.export.txt` for the resource declaration, host control name, route map, and conversion notes.

For a static export, leave **Include linked frames and transitions** unchecked.

## Put the export in your app

The generated `.export.txt` gives the class name to place inside your existing window or view. A prototype starts with the frame selected in Figma. Each linked screen has its own editable XAML file, and the generated C# host controls navigation and transitions.

For **WPF**, keep the generated `.xaml` and `.xaml.cs` together. Add the PNG rule if your project needs it.

```xml
<ItemGroup>
  <Resource Include="FigmaExports/**/*.png" />
</ItemGroup>
```

In a WPF window, use the namespace and class from the export notes.

```xml
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:figma="clr-namespace:FigmaExports">
  <figma:HomePrototypeView />
</Window>
```

For **Avalonia**, use `xmlns:figma="using:FigmaExports"` and `<AvaloniaResource Include="FigmaExports/**/*.png" />`. Keep the generated `.axaml` and `.axaml.cs` together. The generated view and navigation code use the existing app framework.

If your project already has a narrower PNG rule for `FigmaExports`, broaden that rule to include the linked screens' assets.

## Supported transitions

- **Instant**, **Dissolve**, **Push**, **Move in/out**, and **Slide in/out** with duration and direction. Linear, Ease In, Ease Out, and Ease In and Out use lightweight timing curves.
- **On click** creates a keyboard-focusable rectangular hotspot. **After delay** uses the first usable timed link per screen. **Back** returns instantly to the previous screen.
- **Smart Animate** uses Dissolve. Matching-layer interpolation and Motion timeline keyframes are outside this export. Conversion notes identify skipped overlays, interactive variants, unsupported triggers, and easing approximations.
- Display sizes are fixed to the exported designs. Text and simple layouts stay editable. Complex vectors, effects, and mixed typography use PNGs.

When re-exporting a flow, replace its previous files together so removed screens and assets are cleared from the project.
