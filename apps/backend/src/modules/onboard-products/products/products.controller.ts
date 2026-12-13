// Products HTTP surface under /api/staff/products. Creates are POST,
// edits are PUT, and there is no PATCH: list (GET), create (POST),
// update (PUT), delete (DELETE). Image upload is encoded in the same
// JSON body as a base64 data URL.

import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { StaffAuth } from '../common/staff-auth.decorator'
import { NoopStorageService } from '../common/cross-module-ports'
import { ProductsService } from './products.service'
import { parseProductDraft, parseProductPatch } from './dto/product.dto'

@Controller('staff/products')
@StaffAuth()
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly storage: NoopStorageService,
  ) {}

  // The list filters by category, special-meal code and dietary
  // attribute.
  // Every catering page reads the product list — the catalog for its table, the offered
  // menu for the meal picker, the stock page for names and the flight report for prices.
  @Get()
  @RequireScreen('f12.product_catalog', 'f12.offered_menu', 'f12.stock', 'f12.flight_report')
  async list(
    @Query('category') category?: string,
    @Query('typeCode') typeCode?: string,
    @Query('dietaryAttribute') dietaryAttribute?: string,
  ) {
    return this.products.list({
      ...(category ? { category } : {}),
      ...(typeCode ? { typeCode } : {}),
      ...(dietaryAttribute ? { dietaryAttribute } : {}),
    })
  }

  @Get(':id')
  @RequireScreen('f12.product_catalog')
  async get(@Param('id') id: string) {
    return this.products.get(id)
  }

  // The stock page's "receive delivery" dialog adds a product too.
  @Post()
  @HttpCode(201)
  @RequireScreen('f12.product_catalog', 'f12.stock')
  async create(@Body() body: unknown) {
    return this.products.create(parseProductDraft(body), this.storage)
  }

  @Put(':id')
  @RequireScreen('f12.product_catalog')
  async update(@Param('id') id: string, @Body() body: unknown) {
    return this.products.update(id, parseProductPatch(body), this.storage)
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireScreen('f12.product_catalog')
  async remove(@Param('id') id: string) {
    await this.products.remove(id)
  }
}
