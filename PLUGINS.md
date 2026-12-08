# Markdown-AI Plugin Scripts Documentation

Markdown-AI features a powerful extensible plugin and mod system that allows developers to customize and extend functionality by writing or uploading JavaScript plugin scripts (`.js`).

Plugins have access to the global `AIWrapperPlugin` object, application `state`, `MarkdownEditor`, and `themesList`.

---

## The `AIWrapperPlugin` API Reference

### 1. `AIWrapperPlugin.addFormattingOption(btnConfig)`
Adds a custom formatting button to the Markdown editor toolbar.
- **Parameters:** `btnConfig` (Object)
  - `id` (string): Unique identifier for the button.
  - `title` (string): Tooltip title.
  - `icon` (string): FontAwesome icon class (e.g., `'fa-solid fa-star'`).
  - `html` (string, optional): Custom HTML markup for the button.
  - `class` (string, optional): Additional CSS classes.
   - `action` (string | Function): JavaScript code string or function executed when the button is clicked.
   - `buttons` (Array, optional): Array of sub-button configuration objects (`{ id, label, title, class, action }`) to make the toolbar button an expandable dropdown menu.

### 2. `AIWrapperPlugin.addThemeStyle(themeConfig)`
Adds a custom color theme to the appearance settings.
- **Parameters:** `themeConfig` (Object)
  - `name` (string): Theme display name.
  - `icon` (string): FontAwesome icon class.
  - `white`, `whitePanel`, `fontColor`, `black`, `blackPanel`, `darkFontColor` (string, optional): Hex color codes for light/dark themes.
  - `font`, `codeFont` (string, optional): Typography font families.
  - `css` (string, optional): Custom CSS injected into the document head.

### 3. `AIWrapperPlugin.addAgent(agentConfig)`
Registers a prebuilt script agent.
- **Parameters:** `agentConfig` (Object)
  - `id` (string, optional): Unique ID.
  - `name` (string): Agent name.
  - `description` (string): Description of agent behavior.
  - `systemPrompt` (string): System prompt instructions.
  - `model` (string, optional): Target model.

### 4. `AIWrapperPlugin.addPersona(personaConfig)`
Registers a custom chat persona.
- **Parameters:** `personaConfig` (Object)
  - `id` (string, optional): Unique ID.
  - `name` (string): Persona name.
  - `description` (string): Description.
  - `prompt` (string): Persona system prompt.

### 5. `AIWrapperPlugin.addMcpTool(toolConfig)`
Registers a custom MCP tool (including local JavaScript execution tools).
- **Parameters:** `toolConfig` (Object)
  - `id` (string, optional): Unique ID.
  - `name` (string): Tool name.
  - `type` (string): Tool type (e.g., `'HTTP'`, `'SSE'`).
  - `url` (string, optional): Endpoint URL.
  - `description` (string): Description of what the tool does.
  - `enabled` (boolean): Default enabled state.
  - `inputSchema` (Object): JSON Schema object defining tool parameters.
  - `execute(args, context)` (Function, optional): Local execution function for custom script tools.

### 6. `AIWrapperPlugin.addSettingsTab(tabConfig)`
Adds a custom settings tab panel for your plugin.
- **Parameters:** `tabConfig` (Object)
  - `id` (string, optional): Unique tab ID.
  - `title` (string): Tab display title.
  - `icon` (string): FontAwesome icon class.
  - `content` (string, optional): HTML content string.
  - `render(container)` (Function, optional): Custom render function receiving the DOM container element.

### 7. `AIWrapperPlugin.onInit(callback)`
Executes initialization logic once the plugin loads.
- **Parameters:** `callback` (Function)

---

## Example Plugin Script

```javascript
// Example: Custom Star Formatting Button & Cyberpunk Theme Plugin

AIWrapperPlugin.onInit(() => {
    console.log("Cyberpunk & Tools Plugin initialized successfully!");
});

// Add a custom expandable dropdown toolbar button with horizontal sub-buttons
AIWrapperPlugin.addFormattingOption({
    id: 'EmojisDropdown',
    title: 'Insert Emoji',
    icon: 'fa-solid fa-face-smile',
    buttons: [
        { id: 'Star', label: '⭐', title: 'Star', action: "document.execCommand('insertText', false, '⭐')" },
        { id: 'Fire', label: '🔥', title: 'Fire', action: "document.execCommand('insertText', false, '🔥')" },
        { id: 'Heart', label: '❤️', title: 'Heart', action: "document.execCommand('insertText', false, '❤️')" }
    ]
});

// Add a custom theme
AIWrapperPlugin.addThemeStyle({
    name: 'Cyberpunk Neon',
    icon: 'fa-solid fa-bolt',
    white: '#0f051d',
    whitePanel: '#1a0b2e',
    fontColor: '#00ffcc',
    black: '#05020a',
    blackPanel: '#0f051d',
    darkFontColor: '#ff007f',
    css: 'body { text-shadow: 0 0 5px rgba(0,255,204,0.3); }'
});

// Add a custom settings panel tab
AIWrapperPlugin.addSettingsTab({
    id: 'cyberpunk_settings',
    title: 'Cyberpunk Mod',
    icon: 'fa-solid fa-puzzle-piece',
    content: '<div class="p-3 text-xs text-slate-600 dark:text-slate-300">Cyberpunk mod settings panel active.</div>'
});
```
