import { IsIn, IsOptional, IsUUID } from 'class-validator'
import { DELIVERY_STATUSES, type DeliveryStatus } from '../common/bag-delivery.types'

/** Query of `GET /api/staff/bag-deliveries`. Both filters are optional and combine with AND. */
export class ListBagDeliveriesQuery {
  @IsOptional()
  @IsIn(DELIVERY_STATUSES)
  status?: DeliveryStatus

  @IsOptional()
  @IsUUID()
  reportId?: string
}
