import 'dotenv/config';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { DomainErrorFilter } from './common/domain-error.filter';
import { loadEnv } from './config/env';
import { LicenceEditionGate } from './edition/edition-gate';
import { loadEdition } from './edition/load-edition';

async function bootstrap() {
  // Fails here, with a readable message, if the environment is wrong.
  const env = loadEnv();

  // Community, or Enterprise when the edition gate allows it and ee/ is in
  // this build. Fails here if Enterprise is on but ee/ is missing
  // (docs/adr/0018).
  const edition = await loadEdition(new LicenceEditionGate());

  // rawBody keeps the exact request bytes, which the Slack signature check
  // needs (src/modules/slack).
  const app = await NestFactory.create(AppModule.register(edition), { rawBody: true });
  app.use(helmet());
  app.useGlobalFilters(new DomainErrorFilter());
  app.enableShutdownHooks();

  await app.listen(env.PORT);
  console.warn(`riskbound-api listening on :${env.PORT} (${env.NODE_ENV})`);
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
