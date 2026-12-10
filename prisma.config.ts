import { defineConfig } from "prisma/config";

const datasourceUrl = process.env.NEXUS_DATABASE_URL ?? "file:./data/nexus-workspace.sqlite";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: datasourceUrl,
  },
});
