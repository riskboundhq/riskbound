import { Controller, Get, Inject } from '@nestjs/common';
import { SETUP, SetupService } from './setup.service';

// No key: the dashboard asks before anyone has signed in, to know whether
// to offer the first-run page.
@Controller('v1/setup')
export class SetupController {
  constructor(@Inject(SETUP) private readonly setup: SetupService) {}

  @Get()
  state() {
    return this.setup.state();
  }
}
