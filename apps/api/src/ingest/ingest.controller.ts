import { Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { IngestRequest } from './ingest-gate.js';
import { IngestService } from './ingest.service.js';

/** Authenticated by the provider's signature, not by a management credential. */
@Controller('i')
export class IngestController {
  constructor(private readonly ingestService: IngestService) {}

  @Post(':token')
  @HttpCode(200)
  receive(@Req() request: IngestRequest) {
    // The gate looked the token up before the body was read.
    if (!request.ingestSource) throw new Error('No source: did the request skip the ingest gate?');
    // The raw parser leaves no Buffer when a request has no body.
    const body: unknown = request.body;
    const rawBody = Buffer.isBuffer(body) ? body : Buffer.alloc(0);
    return this.ingestService.receive(request.ingestSource, rawBody, request.headers);
  }
}
