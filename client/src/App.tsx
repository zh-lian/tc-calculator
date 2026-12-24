import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { OneScreen, SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type State = ApiResponse<typeof api, "getState">;
type Camera = State["cameras"][number];
type Fps = State["fps"];
const FPS_OPTIONS: Fps[] = ["24", "25", "29.97", "30"];
const SOURCE_STORAGE_KEY = "tc-source-camera-id";

interface TcParts {
  h: number;
  m: number;
  s: number;
  f: number;
}

function nominalFps(fps: Fps): number {
  return fps === "29.97" ? 30 : Number(fps);
}

function partsToFrames(p: TcParts, nominal: number): number {
  return ((p.h * 60 + p.m) * 60 + p.s) * nominal + p.f;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function formatParts(p: TcParts): string {
  return `${pad(p.h)}:${pad(p.m)}:${pad(p.s)}:${pad(p.f)}`;
}

function formatFrames(total: number, nominal: number): string {
  const day = 24 * 60 * 60 * nominal;
  let t = ((total % day) + day) % day;
  const f = t % nominal;
  t = Math.floor(t / nominal);
  const s = t % 60;
  t = Math.floor(t / 60);
  const m = t % 60;
  const h = Math.floor(t / 60);
  return formatParts({ h, m, s, f });
}

/** "16000322" -> "16:00:03:22", partial input formats as it is typed. */
function formatDigits(digits: string): string {
  const groups: string[] = [];
  for (let i = 0; i < digits.length; i += 2) groups.push(digits.slice(i, i + 2));
  return groups.join(":");
}

/** Parse "160003", "16000322", "16:00:03" or "16:00:03:22". Null when invalid. */
function parseTc(raw: string, nominal: number): TcParts | null {
  const text = raw.trim().replace(/\s+/g, "");
  if (!text) return null;
  let nums: number[];
  if (/[:;.]/.test(text)) {
    const pieces = text.split(/[:;.]/);
    if (pieces.length !== 3 && pieces.length !== 4) return null;
    if (pieces.some((piece) => !/^\d{1,2}$/.test(piece))) return null;
    nums = pieces.map(Number);
  } else {
    if (!/^\d+$/.test(text)) return null;
    if (text.length !== 6 && text.length !== 8) return null;
    nums = [];
    for (let i = 0; i < text.length; i += 2) nums.push(Number(text.slice(i, i + 2)));
  }
  const [h = -1, m = -1, s = -1, f = 0] = nums;
  if (h > 23 || m > 59 || s > 59 || f >= nominal) return null;
  return { h, m, s, f };
}

function formatDiff(diffFrames: number, nominal: number): string {
  if (diffFrames === 0) return "同步";
  const sign = diffFrames > 0 ? "+" : "−";
  let rest = Math.abs(diffFrames);
  const f = rest % nominal;
  rest = Math.floor(rest / nominal);
  const s = rest % 60;
  rest = Math.floor(rest / 60);
  const m = rest % 60;
  const h = Math.floor(rest / 60);
  const bits: string[] = [];
  if (h) bits.push(`${h}時`);
  if (m) bits.push(`${m}分`);
  if (s) bits.push(h || m ? `${pad(s)}秒` : `${s}秒`);
  if (f) bits.push(`${f}格`);
  return `${sign}${bits.join("")}`;
}

function baseFrames(camera: Camera, nominal: number): number {
  return partsToFrames({ h: camera.baseH, m: camera.baseM, s: camera.baseS, f: camera.baseF }, nominal);
}

/**
 * Result digits as large as the phone width allows on one line.
 * More result rows shrink the type so input + results stay on one screen;
 * past that the results scroll in the Fill under the fixed input row.
 */
function resultFontSize(resultCount: number): string {
  // Usual case is 2 cameras (1 result row): huge. More sources shrink
  // stepwise, still one line; past that the result list scrolls in the
  // Fill below the fixed input row.
  if (resultCount <= 1) return "clamp(2.75rem, 14.5vw, 4rem)";
  if (resultCount === 2) return "clamp(2.625rem, 13.8vw, 3.75rem)";
  if (resultCount === 3) return "clamp(2.375rem, 12vw, 3.25rem)";
  if (resultCount <= 5) return "clamp(2rem, 10.5vw, 2.75rem)";
  return "clamp(1.75rem, 9.5vw, 2.375rem)";
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/** HH:MM:SS huge in amber; :FF smaller and paler so the eye grabs h/m/s first. */
function TcDisplay({ tc, fontSize }: { tc: string | null; fontSize: string }) {
  const main = tc ? tc.slice(0, 8) : "--:--:--";
  const frames = tc ? tc.slice(8) : ":--";
  return (
    <span
      className="tc-digits block whitespace-nowrap font-extrabold"
      style={{ fontSize, lineHeight: 1.05, letterSpacing: "-0.02em" }}
    >
      <span className={tc ? "text-[var(--panel-text)]" : "text-[var(--panel-dim)] opacity-40"}>{main}</span>
      <span
        style={{ fontSize: "0.62em" }}
        className={tc ? "text-[var(--panel-frames)]" : "text-[var(--panel-dim)] opacity-40"}
      >
        {frames}
      </span>
    </span>
  );
}

type WakeLockSentinelLike = {
  release: () => Promise<void>;
  addEventListener?: (type: "release", listener: () => void) => void;
};
type NavigatorWithWakeLock = Navigator & {
  wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> };
};

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const [sourceId, setSourceId] = useState<number | null>(() => {
    try {
      const saved = window.localStorage.getItem(SOURCE_STORAGE_KEY);
      const id = saved ? Number(saved) : NaN;
      return Number.isInteger(id) && id > 0 ? id : null;
    } catch {
      return null;
    }
  });
  const [digits, setDigits] = useState("");
  const [baselineOpen, setBaselineOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusedOnceRef = useRef(false);

  // Keep the screen awake while editing (phone sits beside the edit bay);
  // silently skip where Wake Lock is unsupported.
  useEffect(() => {
    let sentinel: WakeLockSentinelLike | null = null;
    let cancelled = false;
    const request = async () => {
      if (sentinel) return;
      try {
        const wakeLock = (navigator as NavigatorWithWakeLock).wakeLock;
        if (!wakeLock || document.visibilityState !== "visible") return;
        sentinel = await wakeLock.request("screen");
        // 系統可能自行釋放（低電量等）：記下失效，下次點按/回前景再申請。
        sentinel.addEventListener?.("release", () => {
          sentinel = null;
        });
        if (cancelled) {
          await sentinel.release().catch(() => undefined);
          sentinel = null;
        }
      } catch {
        sentinel = null;
        // Unsupported or denied: nothing to do.
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void request();
    };
    const onPointerDown = () => void request();
    void request();
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("pointerdown", onPointerDown);
      void sentinel?.release().catch(() => undefined);
    };
  }, []);

  // Focus the TC input once on open so the numeric keypad is ready.
  useEffect(() => {
    if (!state.data || focusedOnceRef.current) return;
    focusedOnceRef.current = true;
    inputRef.current?.focus({ preventScroll: true });
  }, [state.data]);

  const applyState = (data: State) => queryClient.setQueryData(["state"], data);
  const onError = () => setNotice("儲存失敗，請再試一次。");

  const addCamera = useMutation({
    mutationFn: (args: Parameters<typeof api.addCamera>[0]) => api.addCamera(args),
    onSuccess: applyState,
    onError,
  });
  const updateCamera = useMutation({
    mutationFn: (args: Parameters<typeof api.updateCamera>[0]) => api.updateCamera(args),
    onSuccess: applyState,
    onError,
  });
  const deleteCamera = useMutation({
    mutationFn: (id: number) => api.deleteCamera({ id }),
    onSuccess: applyState,
    onError,
  });
  const setFps = useMutation({
    mutationFn: (fps: Fps) => api.setFps({ fps }),
    onSuccess: (_data, fps) => {
      queryClient.setQueryData<State>(["state"], (old) => (old ? { ...old, fps } : old));
    },
    onError,
  });

  if (state.isPending) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <p className="px-4 py-10 text-center text-[var(--dim)]">載入中…</p>
      </div>
    );
  }
  if (state.error || !state.data) {
    return (
      <div className="min-h-screen bg-[var(--bg)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <div className="px-4 py-10 text-center">
          <p className="text-[var(--text)]">載入失敗</p>
          <button
            type="button"
            className="mt-4 min-h-12 rounded-[var(--radius)] bg-[var(--accent)] px-5 font-medium text-[var(--on-accent)]"
            onClick={() => state.refetch()}
          >
            重新載入
          </button>
        </div>
      </div>
    );
  }

  const { cameras, fps } = state.data;
  const nominal = nominalFps(fps);
  const source = cameras.find((c) => c.id === sourceId) ?? cameras[0];
  const first = cameras[0];
  const parsed = digits.length === 6 || digits.length === 8 ? parseTc(digits, nominal) : null;
  const inputInvalid = (digits.length === 6 || digits.length === 8) && parsed === null;
  const baselineExpanded = baselineOpen || cameras.length === 0;

  // day: 跨午夜標示（+1 隔日 / −1 前一日），避免 00:13 被誤讀成當天凌晨。
  const resultFor = (camera: Camera): { tc: string; day: number } | null => {
    if (!parsed || !source) return null;
    const raw =
      partsToFrames(parsed, nominal) + baseFrames(camera, nominal) - baseFrames(source, nominal);
    return { tc: formatFrames(raw, nominal), day: Math.floor(raw / (24 * 60 * 60 * nominal)) };
  };
  const hint =
    digits.length === 0
      ? "打 6 碼出結果，續打 2 碼格數 · 點框清空重打"
      : digits.length < 6
        ? `還差 ${6 - digits.length} 碼出結果`
        : digits.length === 7
          ? "再打 1 碼格數，或刪 1 碼用整秒"
          : "點框清空重打";
  const others = cameras.filter((c) => c.id !== source?.id);
  const fontSize = resultFontSize(others.length);

  const chooseSource = (id: number) => {
    setSourceId(id);
    try {
      window.localStorage.setItem(SOURCE_STORAGE_KEY, String(id));
    } catch {
      // Remembering is best-effort.
    }
  };

  const handleCopy = async (key: string, text: string) => {
    if (await copyText(text)) {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1600);
    } else {
      setNotice("複製失敗，請長按選取文字複製。");
    }
  };

  const handleAdd = () => {
    const used = new Set(cameras.map((c) => c.name));
    let name = `${cameras.length + 1}號機`;
    for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      if (!used.has(`${letter}帶`)) {
        name = `${letter}帶`;
        break;
      }
    }
    const base = first
      ? { baseH: first.baseH, baseM: first.baseM, baseS: first.baseS, baseF: first.baseF }
      : { baseH: 0, baseM: 0, baseS: 0, baseF: 0 };
    addCamera.mutate({ name, ...base });
  };

  return (
    <OneScreen role="main" className="bg-[var(--bg)] px-3 text-[var(--text)]">
      {/* ── 來源＋輸入：固定列，永遠在頂部 ──
          結果與基準在下方 Fill 內捲動，捲動內容在輸入列下緣乾淨裁切；
          不用 sticky，否則結果列會鑽到輸入區底下被遮住（標籤消失）。 */}
      <div className="pt-2 pb-2">
        <div className="flex flex-wrap items-center gap-2">
        <span
          className={
            cameras.length > 3 ? "sr-only" : "shrink-0 text-sm font-medium text-[var(--dim)]"
          }
        >
          來源
        </span>
        {cameras.map((camera) => {
          const active = source?.id === camera.id;
          return (
            <button
              key={camera.id}
              type="button"
              aria-pressed={active}
              onClick={() => chooseSource(camera.id)}
              className={`min-h-12 max-w-[42vw] truncate rounded-[var(--radius)] font-bold ${
                cameras.length > 4 ? "px-4 text-base" : "px-6 text-lg"
              } ${
                active
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
              }`}
            >
              {camera.name}
            </button>
          );
          })}
        </div>

        {/* 輸入區：藍底青字，與下方琥珀結果明確區隔 */}
        <div className="mt-2 overflow-hidden rounded-[var(--radius)] bg-[var(--input-bg)] ring-1 ring-[var(--input-text)]/40">
          <div className="px-4 pt-2 pb-2.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="tc-input" className="text-sm font-semibold text-[var(--input-text)]">
              輸入{source ? ` ${source.name}` : ""} TC
            </label>
            <span className="tc-digits text-xs text-[var(--panel-dim)]">{fps} fps</span>
          </div>
          <input
            id="tc-input"
            ref={inputRef}
            value={formatDigits(digits)}
            onChange={(e) => setDigits(e.target.value.replace(/\D/g, "").slice(0, 8))}
            onFocus={(e) => e.currentTarget.select()}
            onClick={() => {
              // 連續對時：點一下清空重打，不用逐字刪。
              if (digits) setDigits("");
            }}
            inputMode="numeric"
            pattern="[0-9]*"
            autoFocus
            autoComplete="off"
            disabled={cameras.length === 0}
            placeholder="--:--:--:--"
            aria-invalid={inputInvalid}
            className="tc-digits w-full bg-transparent font-extrabold text-[var(--input-text)] caret-[var(--input-text)] outline-none placeholder:text-[var(--panel-dim)] placeholder:opacity-40"
            style={{ fontSize: "clamp(2.5rem, 12vw, 3rem)", lineHeight: 1.15, letterSpacing: "-0.02em" }}
          />
          <p className="mt-0.5 min-h-5 text-xs" role={inputInvalid ? "alert" : undefined}>
            {inputInvalid ? (
              <span className="text-[#ff7a6b]">數值不對：時 00–23、分秒 00–59、格數小於 {nominal}</span>
            ) : (
              <span className="text-[var(--panel-dim)]">{hint}</span>
            )}
            </p>
          </div>
        </div>
      </div>

      <OneScreen.Fill scroll className="overscroll-contain pb-6">
        <section aria-label="換算結果">
          {/* 結果區：機位名小字在上，TC 大字在下；整列點按複製（不顯示按鈕） */}
          <div className="overflow-hidden rounded-[var(--radius)] bg-[var(--panel)] ring-1 ring-[var(--border)]">
            {others.map((camera) => {
              const result = resultFor(camera);
              const tc = result?.tc ?? null;
              const dayTag = result && result.day !== 0 ? (result.day > 0 ? "隔日" : "前一日") : null;
              const diff = source ? formatDiff(baseFrames(camera, nominal) - baseFrames(source, nominal), nominal) : "";
              const copied = copiedKey === `cam-${camera.id}`;
              const content = (
                <>
                  <span className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-lg font-bold text-[var(--signal)]">{camera.name}</span>
                      {dayTag && (
                        <span className="shrink-0 rounded-full px-2 py-0.5 text-xs font-bold text-[var(--accent)] ring-1 ring-[var(--accent)]/60">
                          {dayTag}
                        </span>
                      )}
                    </span>
                    <span
                      className={`tc-digits rounded-full px-2.5 py-0.5 text-sm font-semibold ring-1 ${
                        copied
                          ? "text-[var(--signal)] ring-[var(--signal)]/60"
                          : "text-[var(--panel-dim)] ring-white/15"
                      }`}
                    >
                      {copied ? "已複製" : diff}
                    </span>
                  </span>
                  <span className="mt-1 block">
                    <TcDisplay tc={tc} fontSize={fontSize} />
                  </span>
                </>
              );
              return tc ? (
                <button
                  key={camera.id}
                  type="button"
                  aria-label={`${camera.name} TC ${tc}${dayTag ? `（${dayTag}）` : ""}，點按複製`}
                  onClick={() => handleCopy(`cam-${camera.id}`, tc)}
                  className="block w-full border-t border-white/10 px-4 py-3 text-left first:border-t-0 active:bg-white/5"
                >
                  {content}
                </button>
              ) : (
                <div key={camera.id} className="border-t border-white/10 px-4 py-3 first:border-t-0">
                  {content}
                </div>
              );
            })}

            {cameras.length === 0 && (
              <p className="px-4 py-5 text-center text-sm text-[var(--panel-dim)]">還沒有機位，先在下方新增。</p>
            )}
            {cameras.length === 1 && (
              <p className="px-4 py-5 text-center text-sm text-[var(--panel-dim)]">
                只有一台機位，在下方「基準對時」新增其他機位。
              </p>
            )}
          </div>
        </section>

        {/* ── 基準對時（預設收合） ───────────────── */}
        <section aria-label="基準對時" className="mt-2">
          <button
            type="button"
            aria-expanded={baselineExpanded}
            onClick={() => setBaselineOpen((open) => !open)}
            className="flex min-h-12 w-full items-center justify-between gap-3 rounded-[var(--radius)] bg-[var(--surface)] px-4 py-2 text-left ring-1 ring-[var(--border)]"
          >
            <span className="font-bold">
              基準對時
              <span className="ml-2 text-sm font-normal text-[var(--dim)]">
                {cameras.length} 機位 · {fps} fps
              </span>
            </span>
            <span aria-hidden="true" className="text-[var(--dim)]">
              {baselineExpanded ? "▾" : "▸"}
            </span>
          </button>

          {notice && (
            <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
              {notice}
            </p>
          )}

          {baselineExpanded && (
            <div className="mt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-[var(--dim)]">
                  同一時刻各機 TC 填這裡，差值自動套用。機位可任意新增，名稱可自訂（如空拍、GoPro、側拍）。
                  {fps === "29.97" && "29.97 以 30 格進位計算（非丟格）。"}
                </p>
                <div className="flex items-center gap-1" role="group" aria-label="幀率">
                  <span className="mr-1 text-sm text-[var(--dim)]">幀率</span>
                  {FPS_OPTIONS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={fps === option}
                      onClick={() => setFps.mutate(option)}
                      className={`tc-digits min-h-12 rounded-[var(--radius)] px-3.5 text-sm font-semibold ${
                        fps === option
                          ? "bg-[var(--accent)] text-[var(--on-accent)]"
                          : "bg-[var(--surface)] ring-1 ring-[var(--border)]"
                      }`}
                    >
                      {option}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={handleAdd}
                disabled={addCamera.isPending}
                className="mt-2 min-h-12 w-full rounded-[var(--radius)] bg-[var(--surface)] font-bold text-[var(--accent)] ring-1 ring-[var(--accent)]/60 disabled:opacity-50"
              >
                ＋ 新增機位
              </button>

              <ul className="mt-2 space-y-2">
                {cameras.map((camera, index) => (
                  <CameraRow
                    key={camera.id}
                    camera={camera}
                    nominal={nominal}
                    diffText={
                      index === 0 || !first
                        ? "基準機"
                        : `比 ${first.name} ${formatDiff(baseFrames(camera, nominal) - baseFrames(first, nominal), nominal)}`
                    }
                    onSave={(name, base) =>
                      updateCamera.mutate({
                        id: camera.id,
                        name,
                        baseH: base.h,
                        baseM: base.m,
                        baseS: base.s,
                        baseF: base.f,
                      })
                    }
                    onDelete={() => deleteCamera.mutate(camera.id)}
                  />
                ))}
              </ul>

              <button
                type="button"
                onClick={handleAdd}
                disabled={addCamera.isPending}
                className="mt-2 min-h-12 w-full rounded-[var(--radius)] border-2 border-dashed border-[var(--border)] font-medium text-[var(--dim)] disabled:opacity-50"
              >
                ＋ 新增機位
              </button>
            </div>
          )}
        </section>
      </OneScreen.Fill>
    </OneScreen>
  );
}

function CameraRow({
  camera,
  nominal,
  diffText,
  onSave,
  onDelete,
}: {
  camera: Camera;
  nominal: number;
  diffText: string;
  onSave: (name: string, base: TcParts) => void;
  onDelete: () => void;
}) {
  const savedBase = formatParts({ h: camera.baseH, m: camera.baseM, s: camera.baseS, f: camera.baseF });
  const [name, setName] = useState(camera.name);
  const [baseText, setBaseText] = useState(savedBase);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const focusedRef = useRef<string | null>(null);
  const savedKey = `${camera.name}|${savedBase}`;
  const prevSavedKeyRef = useRef<string | null>(null);

  // 基準/名稱真的存進去後閃「已儲存」，不用猜有沒有存到。
  useEffect(() => {
    const prev = prevSavedKeyRef.current;
    prevSavedKeyRef.current = savedKey;
    if (prev === null || prev === savedKey) return;
    setSavedFlash(true);
    const timer = window.setTimeout(() => setSavedFlash(false), 1800);
    return () => window.clearTimeout(timer);
  }, [savedKey]);

  // Follow saved values (e.g. after another edit) without clobbering typing.
  useEffect(() => {
    if (focusedRef.current !== "name") setName(camera.name);
  }, [camera.name]);
  useEffect(() => {
    if (focusedRef.current !== "base") setBaseText(savedBase);
  }, [savedBase]);

  const commit = (nextName: string, nextBaseText: string) => {
    const trimmed = nextName.trim();
    const base = parseTc(nextBaseText, nominal);
    if (!trimmed) {
      setError("機位名稱不能空白");
      return;
    }
    if (!base) {
      setError("基準 TC 格式不對：6 碼或 8 碼數字");
      return;
    }
    setError("");
    if (trimmed !== camera.name || formatParts(base) !== savedBase) {
      onSave(trimmed, base);
    }
  };

  if (confirming) {
    return (
      <li className="flex min-h-12 flex-wrap items-center gap-2 rounded-[var(--radius)] bg-[var(--surface)] px-3 py-2 ring-1 ring-[var(--border)]">
        <span className="flex-1 text-sm">
          刪除 {camera.name}？基準 {savedBase} 一併移除。
        </span>
        <button
          type="button"
          onClick={() => setConfirming(false)}
          className="min-h-12 rounded-lg px-4 font-medium ring-1 ring-[var(--border)]"
        >
          取消
        </button>
        <button
          type="button"
          onClick={onDelete}
          className="min-h-12 rounded-lg bg-[var(--danger)] px-4 font-semibold text-white"
        >
          刪除
        </button>
      </li>
    );
  }

  return (
    <li className="rounded-[var(--radius)] bg-[var(--surface)] px-3 py-2 ring-1 ring-[var(--border)]">
      <div className="flex items-center gap-2">
        <input
          aria-label="機位名稱"
          value={name}
          maxLength={20}
          onFocus={() => (focusedRef.current = "name")}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            focusedRef.current = null;
            commit(name, baseText);
          }}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="min-h-12 w-24 shrink-0 rounded-lg bg-[var(--panel)] px-2 text-center font-semibold text-white outline-none ring-1 ring-[var(--border)] focus:ring-2 focus:ring-[var(--accent)]"
        />
        <input
          aria-label={`${camera.name} 基準 TC`}
          value={baseText}
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          onFocus={(e) => {
            focusedRef.current = "base";
            e.currentTarget.select();
          }}
          onChange={(e) => setBaseText(formatDigits(e.target.value.replace(/\D/g, "").slice(0, 8)))}
          onBlur={() => {
            focusedRef.current = null;
            commit(name, baseText);
          }}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="tc-digits min-h-12 min-w-0 flex-1 rounded-lg bg-[var(--panel)] px-2 text-center text-xl font-bold text-[var(--panel-text)] outline-none ring-1 ring-[var(--border)] focus:ring-2 focus:ring-[var(--accent)]"
        />
        <button
          type="button"
          aria-label={`刪除 ${camera.name}`}
          onClick={() => setConfirming(true)}
          className="min-h-12 min-w-12 shrink-0 rounded-lg text-lg text-[var(--dim)] ring-1 ring-[var(--border)]"
        >
          ✕
        </button>
      </div>
      <p
        className={`mt-1.5 text-sm ${error ? "text-[var(--danger)]" : "text-[var(--dim)]"}`}
        role={error ? "alert" : undefined}
      >
        {error || (
          <>
            {diffText}
            {savedFlash && <span className="ml-2 font-semibold text-[var(--signal)]">已儲存</span>}
          </>
        )}
      </p>
    </li>
  );
}
