import { Controller, Get, Header, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController, ApiTags } from '@nestjs/swagger';
import { minAge } from '../auth/age';
import { COMMUNITY_POLICIES, policiesHtml } from './policies';

/** Normas de la comunidad: públicas, sin sesión, para la app y para la web. */
@ApiTags('policies')
@Controller('policies')
export class PoliciesController {
  @Get('community')
  @Header('Cache-Control', 'public, max-age=300')
  community() { return { ...COMMUNITY_POLICIES, minAge: minAge() }; }
}

@ApiExcludeController()
@Controller({ path: 'normas', version: VERSION_NEUTRAL })
export class PoliciesPageController {
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
  page() { return policiesHtml(); }
}
