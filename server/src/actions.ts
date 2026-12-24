import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, eq, max } from "drizzle-orm";
import * as schema from "./schema";

const fpsSchema = z.enum(["24", "25", "29.97", "30"]);
const cameraSchema = z.object({
  id: z.number(),
  name: z.string(),
  baseH: z.number(),
  baseM: z.number(),
  baseS: z.number(),
  baseF: z.number(),
});
const stateResponse = z.object({
  cameras: z.array(cameraSchema),
  fps: fpsSchema,
});
const okResponse = z.object({ ok: z.literal(true) });

type State = z.infer<typeof stateResponse>;

async function loadState(ctx: Ctx): Promise<State> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.cameras).orderBy(asc(schema.cameras.sort), asc(schema.cameras.id));
  const [setting] = await db.select().from(schema.settings).where(eq(schema.settings.id, 1));
  return {
    cameras: rows.map((r) => ({ id: r.id, name: r.name, baseH: r.baseH, baseM: r.baseM, baseS: r.baseS, baseF: r.baseF })),
    fps: setting?.fps ?? "30",
  };
}

export const Actions = {
  getState: defineAction({
    description: "Returns the saved camera list with each camera's reference timecode, plus the frame rate.",
    request: z.object({}),
    response: stateResponse,
    async handler(ctx): Promise<State> {
      return loadState(ctx);
    },
  }),

  addCamera: defineAction({
    description: "Adds a camera with a name and reference timecode to the sync list.",
    request: z.object({
      name: z.string().trim().min(1).max(20),
      baseH: z.number().int().min(0).max(23),
      baseM: z.number().int().min(0).max(59),
      baseS: z.number().int().min(0).max(59),
      baseF: z.number().int().min(0).max(29),
    }),
    response: stateResponse,
    async handler(ctx, args): Promise<State> {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select({ value: max(schema.cameras.sort) }).from(schema.cameras);
      await db.insert(schema.cameras).values({ ...args, sort: (row?.value ?? -1) + 1 });
      ctx.invalidateQueries();
      return loadState(ctx);
    },
  }),

  updateCamera: defineAction({
    description: "Renames a camera or changes its reference timecode.",
    request: z.object({
      id: z.number().int().positive(),
      name: z.string().trim().min(1).max(20),
      baseH: z.number().int().min(0).max(23),
      baseM: z.number().int().min(0).max(59),
      baseS: z.number().int().min(0).max(59),
      baseF: z.number().int().min(0).max(29),
    }),
    response: stateResponse,
    async handler(ctx, args): Promise<State> {
      const db = ctx.db<typeof schema>();
      const { id, ...values } = args;
      await db.update(schema.cameras).set(values).where(eq(schema.cameras.id, id));
      ctx.invalidateQueries();
      return loadState(ctx);
    },
  }),

  deleteCamera: defineAction({
    description: "Removes a camera from the sync list.",
    request: z.object({ id: z.number().int().positive() }),
    response: stateResponse,
    async handler(ctx, args): Promise<State> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.cameras).where(eq(schema.cameras.id, args.id));
      ctx.invalidateQueries();
      return loadState(ctx);
    },
  }),

  setFps: defineAction({
    description: "Sets the frame rate used for frame carry in timecode conversion.",
    request: z.object({ fps: fpsSchema }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.settings)
        .values({ id: 1, fps: args.fps })
        .onConflictDoUpdate({ target: schema.settings.id, set: { fps: args.fps } });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
