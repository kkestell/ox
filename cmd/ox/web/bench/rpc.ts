// Client is a JSON-RPC connection to oxd's socket that the benchmark seeds
// sessions and starts streams through, and that waits on the updates oxd
// publishes.
import { createConnection, type Socket } from "node:net";

export class Client {
  #socket: Socket;
  #nextId = 1;
  #pending = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>();
  #listeners = new Set<() => void>();
  #failure: Error | undefined;
  // ended counts each session's turns that have published their result.
  #ended = new Map<string, number>();

  constructor(path: string) {
    this.#socket = createConnection(path);
    const fail = (error: Error) => {
      this.#failure = error;
      for (const call of this.#pending.values()) call.reject(error);
      this.#pending.clear();
      for (const listener of this.#listeners) listener();
    };
    this.#socket.on("error", fail);
    this.#socket.on("close", () => fail(new Error("benchmark RPC connection closed")));
    let buffered = "";
    this.#socket.on("data", (data) => {
      buffered += data;
      for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
        const line = JSON.parse(buffered.slice(0, i));
        buffered = buffered.slice(i + 1);
        if (line.method) {
          const { session_id: id, type } = line.params ?? {};
          if (line.method === "session/update" && type === "result")
            this.#ended.set(id, (this.#ended.get(id) ?? 0) + 1);
          for (const listener of this.#listeners) listener();
          continue;
        }
        const call = this.#pending.get(line.id);
        this.#pending.delete(line.id);
        if (line.error) call?.reject(new Error(JSON.stringify(line.error)));
        else call?.resolve(line.result);
      }
    });
  }

  request<T>(method: string, params: object): Promise<T> {
    if (this.#failure) return Promise.reject(this.#failure);
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`benchmark RPC timed out: ${method}`));
      }, 60_000);
      this.#pending.set(id, {
        resolve: (result) => {
          clearTimeout(timer);
          resolve(result as T);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.#socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  // turns resolves once a session's turns have published count results in
  // all.
  turns(sessionId: string, count: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#listeners.delete(check);
        reject(new Error(`benchmark timed out waiting for turn ${count} of ${sessionId}`));
      }, 60_000);
      const check = () => {
        if (!this.#failure && (this.#ended.get(sessionId) ?? 0) < count) return false;
        clearTimeout(timer);
        this.#listeners.delete(check);
        if (this.#failure) reject(this.#failure);
        else resolve();
        return true;
      };
      if (!check()) this.#listeners.add(check);
    });
  }

  close() {
    this.#socket.end();
  }
}
