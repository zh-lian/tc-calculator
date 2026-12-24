DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE cameras (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  base_h INTEGER NOT NULL,
  base_m INTEGER NOT NULL,
  base_s INTEGER NOT NULL,
  base_f INTEGER NOT NULL,
  sort INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE settings (
  id INTEGER PRIMARY KEY,
  fps TEXT NOT NULL
);
--> statement-breakpoint
INSERT INTO settings (id, fps) VALUES (1, '30');
