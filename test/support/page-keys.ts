export const copyKey = (path: string) => `<button class="copy-key" type="button" data-copy="${path}" aria-label="Copy ${path}">copy</button>`;
export const fileKey = (path: string) =>
  `<button class="file-key" type="button" data-file="${path}" aria-haspopup="dialog" aria-label="File ${path}"><svg class="icon" aria-hidden="true"><use href="#i-file"/></svg>file</button>`;

export const answering = (answer: () => Response | Promise<Response>) => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return answer();
  }) as unknown as typeof fetch;
  return calls;
};

export const hangingUntilAborted = () => {
  globalThis.fetch = ((_url: string, init?: RequestInit) =>
    new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch;
};

export const streamingUntilAborted = (first: number[]) => {
  globalThis.fetch = (async (_url: string, init?: RequestInit) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(first));
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
        },
      }),
    )) as unknown as typeof fetch;
};
