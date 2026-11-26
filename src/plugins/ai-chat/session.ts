import type { ChatTurn, ProviderId } from "../../shared/ai/types";

export type AnswerStatus = "waiting" | "streaming" | "done" | "error" | "stopped";

export interface Answer {
  provider: ProviderId;
  requestId: string;
  /** Model or tool shown with the answer, e.g. "claude-opus-5-5". */
  model?: string;
  text: string;
  status: AnswerStatus;
  /** What's happening while there's no text yet, e.g. "Reading the document…". */
  activity?: string;
  error?: string;
  /** Shown above the answer, e.g. that only the text of a long PDF was sent. */
  notice?: string;
}

export interface Exchange {
  question: string;
  answers: Answer[];
}

/** The chat about one document. Each AI keeps its own thread: earlier questions it answered, with its answers. */
export class ChatSession {
  readonly exchanges: Exchange[] = [];

  constructor(readonly key: string) {}

  /** Earlier turns to send to a provider: only the questions it answered, so each AI's thread stays coherent. */
  historyFor(provider: ProviderId): ChatTurn[] {
    const turns: ChatTurn[] = [];
    for (const exchange of this.exchanges) {
      const answer = exchange.answers.find((a) => a.provider === provider);
      if (!answer || answer.status !== "done" || !answer.text.trim()) continue;
      turns.push({ role: "user", text: exchange.question }, { role: "assistant", text: answer.text });
    }
    return turns;
  }

  get busy(): boolean {
    return this.exchanges.some((e) => e.answers.some((a) => a.status === "waiting" || a.status === "streaming"));
  }

  clear(): void {
    this.exchanges.length = 0;
  }
}

/** A stable id for an open document, the same in any tab or window it moves to. */
export function documentKey(fingerprint: string | undefined, name: string, byteLength: number): string {
  return `${fingerprint ?? "nofp"}:${byteLength}:${name}`;
}
