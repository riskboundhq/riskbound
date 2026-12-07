import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import { DomainError } from './errors';

interface Reply {
  status(code: number): { json(body: unknown): void };
}

// Turns errors into JSON responses. Unknown errors are logged in full and
// answered with a generic message, so internals never reach a client.
@Catch()
export class DomainErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const reply = host.switchToHttp().getResponse<Reply>();

    if (exception instanceof DomainError) {
      reply
        .status(exception.status)
        .json({ code: exception.code, message: exception.message });
      return;
    }
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      reply
        .status(exception.getStatus())
        .json(typeof body === 'string' ? { code: 'error', message: body } : body);
      return;
    }

    // The body parser refuses a request that is too large before any route
    // runs. That is the caller's mistake, not ours.
    if ((exception as { type?: string } | null)?.type === 'entity.too.large') {
      reply
        .status(413)
        .json({ code: 'request_too_large', message: 'The request body is too large' });
      return;
    }

    console.error('unhandled error', exception);
    reply.status(500).json({ code: 'internal_error', message: 'Something went wrong' });
  }
}
