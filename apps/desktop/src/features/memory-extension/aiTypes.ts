export type AiToolStatus = "running" | "done" | "error" | "cancelled";

export interface AiTextPart {
  kind: "text";
  text: string;
}

export interface AiReasoningPart {
  kind: "reasoning";
  text: string;
}

export interface AiToolPart {
  kind: "tool";
  callId: string;
  name: string;
  arguments?: unknown;
  status: AiToolStatus;
  result?: unknown;
  error?: string;
}

export interface AiActionPart {
  kind: "action";
  requestId: string;
  prompt: string;
  options: string[];
  answer?: string;
  expired?: boolean;
}

export interface AiErrorPart {
  kind: "error";
  message: string;
}

export type AiPart =
  | AiTextPart
  | AiReasoningPart
  | AiToolPart
  | AiActionPart
  | AiErrorPart;

export interface AiUiMessage {
  id: string;
  role: "user" | "assistant";
  text?: string;
  parts?: AiPart[];
  stopped?: boolean;
  interrupted?: boolean;
}

export type AiEvent =
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "tool_start"; callId: string; name: string; arguments?: unknown }
  | {
      type: "tool_end";
      callId: string;
      name?: string;
      ok?: boolean;
      result?: unknown;
      error?: string;
    }
  | { type: "user_action"; requestId: string; prompt: string; options?: string[] }
  | { type: "user_action_resolved"; requestId: string; response: string }
  | { type: "error"; message: string }
  | { type: "cancelled" };
