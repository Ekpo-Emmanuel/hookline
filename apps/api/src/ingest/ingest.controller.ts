import { Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { IngestService } from './ingest.service.js';

/** Authenticated by the provider's signature, not by a management credential. */
@Controller('i')
export class IngestController {
  constructor(private readonly ingestService: IngestService) {}

  @Post(':token')
  @HttpCode(200)
  receive(@Param('token') token: string, @Req() request: Request) {
    // The raw parser leaves no Buffer when a request has no body.
    const body: unknown = request.body;
    const rawBody = Buffer.isBuffer(body) ? body : Buffer.alloc(0);
    return this.ingestService.receive(token, rawBody, request.headers);
  }
}
