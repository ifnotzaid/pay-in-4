import { createApp } from "./server.ts";

const port = Number(process.env.PORT ?? 3000);
createApp().server.listen(port, () => console.log(`pay-in-4 listening on http://localhost:${port}`));
