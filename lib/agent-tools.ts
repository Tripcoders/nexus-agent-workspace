export type AgentToolName =
  | "run_powershell"
  | "open_chromium"
  | "browser_navigate"
  | "browser_read_page"
  | "browser_click"
  | "browser_type"
  | "browser_press_key"
  | "browser_screenshot";

export type AgentToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

export type AgentToolDefinition = {
  type: "function";
  function: {
    name: AgentToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
};

const objectSchema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

export const agentTools: AgentToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "run_powershell",
      description: "Run a PowerShell command on this local computer. The user must approve the exact command before it runs. Use this for local files, applications, services, and host tasks.",
      parameters: objectSchema({
        command: { type: "string", description: "The PowerShell command to run." },
        working_directory: { type: "string", description: "Optional existing folder to use as the command working directory." },
      }, ["command"]),
    },
  },
  {
    type: "function",
    function: {
      name: "open_chromium",
      description: "Launch a visible Google Chrome (Chromium) window and open an HTTP or HTTPS address. The user must approve the address first.",
      parameters: objectSchema({ url: { type: "string", description: "HTTP or HTTPS page to open." } }, ["url"]),
    },
  },
  {
    type: "function",
    function: {
      name: "browser_navigate",
      description: "Navigate the controlled Chromium browser to an HTTP or HTTPS address. The user must approve the navigation first.",
      parameters: objectSchema({ url: { type: "string", description: "HTTP or HTTPS page to open." } }, ["url"]),
    },
  },
  {
    type: "function",
    function: {
      name: "browser_read_page",
      description: "Read the visible page title, address, and text from the controlled Chromium browser after user approval.",
      parameters: objectSchema({}),
    },
  },
  {
    type: "function",
    function: {
      name: "browser_click",
      description: "Click the first element matching a CSS selector in the controlled Chromium browser after user approval.",
      parameters: objectSchema({ selector: { type: "string", description: "CSS selector for the target element." } }, ["selector"]),
    },
  },
  {
    type: "function",
    function: {
      name: "browser_type",
      description: "Fill an input or editable field matching a CSS selector in the controlled Chromium browser after user approval.",
      parameters: objectSchema({
        selector: { type: "string", description: "CSS selector for an input or editable field." },
        text: { type: "string", description: "Text to enter." },
      }, ["selector", "text"]),
    },
  },
  {
    type: "function",
    function: {
      name: "browser_press_key",
      description: "Press a keyboard key in the controlled Chromium browser after user approval. Use a Playwright key name such as Enter, Tab, Escape, or Control+A.",
      parameters: objectSchema({ key: { type: "string", description: "Key or key combination to press." } }, ["key"]),
    },
  },
  {
    type: "function",
    function: {
      name: "browser_screenshot",
      description: "Capture the controlled Chromium page and show it in the workspace after user approval.",
      parameters: objectSchema({}),
    },
  },
];

export const agentToolNames = agentTools.map((tool) => tool.function.name) as AgentToolName[];

export const agentToolLabels: Record<AgentToolName, string> = {
  run_powershell: "Run PowerShell",
  open_chromium: "Open Chromium",
  browser_navigate: "Navigate Chromium",
  browser_read_page: "Read page content",
  browser_click: "Click page element",
  browser_type: "Enter text in Chromium",
  browser_press_key: "Press a browser key",
  browser_screenshot: "Capture browser view",
};
