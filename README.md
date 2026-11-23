# Figma to Avalonia

This local Figma Design plugin exports a selected frame or layer as an Avalonia `UserControl`. It runs in Figma Desktop and needs no API token, server, or build step.

## Export from Figma

1. Extract the plugin ZIP and keep `manifest.json`, `code.js`, and `ui.html` together.
2. Open a Figma Design file in **Figma Desktop**. Use **Plugins → Development → Import plugin from manifest** and choose `manifest.json`.
3. Select a single frame in Figma’s **Layers** panel. Run **Figma to Avalonia** from **Plugins → Development**, click **Prepare export**, then **Download ZIP**. The plugin checks what is selected when you click **Prepare export**.

Figma may require a Figma-generated plugin ID on some setups. If it rejects the manifest's local ID, use **Plugins → Development → New plugin** with **Figma design** and **Custom UI**. Copy the generated `id` into this plugin's `manifest.json`, then import this manifest again.

## Use the export in an Avalonia project

1. Create a `FigmaExports` folder beside your Avalonia app's `.csproj`. Extract the export ZIP into it. Its generated `.axaml`, `.axaml.cs`, and optional `.Assets` folder should stay together.
2. For exports with PNGs, add the following to your `.csproj` if the files aren't included by an existing `AvaloniaResource` glob.

   ```xml
   <ItemGroup>
     <AvaloniaResource Include="FigmaExports/**/*.png" />
   </ItemGroup>
   ```

3. Add the namespace to your host view and insert the generated control. Use the class name from your export.

   ```xml
   <Window xmlns="https://github.com/avaloniaui"
           xmlns:figma="using:FigmaExports">
     <figma:DashboardView />
   </Window>
   ```

   You can also instantiate `new FigmaExports.DashboardView()` from C#. Exporting another design with the same sanitized name generates the same class and filenames. Rename the Figma frame before exporting if you want both views in one project.

## What transfers

- Frames and groups use nested Avalonia layouts. Simple horizontal and vertical Auto Layout use `StackPanel`. Free positioning and more complex Auto Layout use `Canvas` at the design's measured size.
- Plain text becomes `TextBlock` with its font, size, weight, alignment, and common decorations. Solid rectangles, rounded corners, and full ellipses become editable Avalonia elements.
- Images, complex vectors, gradients, masks, effects, and mixed typography use PNGs. A mask or blend may require rasterizing a whole containing frame. The export's `.export.txt` lists fallbacks and any positioning notes.
- Sizes are fixed to the selected design. Add responsive behavior, native interactive controls, commands, and data bindings in Avalonia. Fonts must be available to the app. Text metrics, clipping, and effects can differ from the Figma rendering.
