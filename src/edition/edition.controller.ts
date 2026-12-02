import { All, Controller, Get, Inject } from '@nestjs/common';
import { EDITION, EnterpriseFeatureError, type EditionInfo } from './edition';

// Which edition this server runs, and its Enterprise features. No key: it
// says nothing about any tenant, and the dashboard's sign-in page reads it.
@Controller('v1/edition')
export class EditionController {
  constructor(@Inject(EDITION) private readonly edition: EditionInfo) {}

  @Get()
  get(): EditionInfo {
    return this.edition;
  }
}

// Registered only in the Community edition. The routes of Enterprise
// features answer 402 with a message that names the feature, instead of a
// bare 404 that looks like a typo. No key is needed to learn that a
// feature is missing.
@Controller()
export class EnterpriseOnlyController {
  @All(['v1/insure', 'v1/insure/*'])
  insure(): never {
    throw new EnterpriseFeatureError('insure');
  }

  @All(['v1/sso', 'v1/sso/*'])
  sso(): never {
    throw new EnterpriseFeatureError('sso');
  }
}
