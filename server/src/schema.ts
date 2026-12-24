import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const cameras = sqliteTable("cameras", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  baseH: integer("base_h").notNull(),
  baseM: integer("base_m").notNull(),
  baseS: integer("base_s").notNull(),
  baseF: integer("base_f").notNull(),
  sort: integer("sort").notNull(),
});

export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(),
  fps: text("fps", { enum: ["24", "25", "29.97", "30"] }).notNull(),
});
