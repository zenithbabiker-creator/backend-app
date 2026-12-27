import 'dotenv/config';
import { createApp } from './app.ts';

async function main(): Promise<void> {
  const { app, authService } = createApp();
  await authService.ensureInitialAdminFromEnv();

  const port = Number.parseInt(process.env.PORT ?? '3000', 10);
  app.listen(port, '0.0.0.0', () => {
    console.log(`App-Agri-tech Backend Auth API listening on port ${port}`);
  });
}

main().catch((err) => {
  console.error('Fatal backend startup error:', err);
  process.exit(1);
});
