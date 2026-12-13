// WarehouseStock module: the stock of a warehouse, per product.

import { Module } from '@nestjs/common'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { WarehouseStockController } from './warehouse-stock.controller'
import { WarehouseStockService } from './warehouse-stock.service'

@Module({
  imports: [AuditModule],
  controllers: [WarehouseStockController],
  providers: [WarehouseStockService],
  exports: [WarehouseStockService],
})
export class WarehouseStockModule {}
