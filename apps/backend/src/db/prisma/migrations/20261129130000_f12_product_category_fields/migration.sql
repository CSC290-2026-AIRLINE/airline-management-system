UPDATE product SET is_premium = false WHERE category <> 'meal' AND is_premium;

DELETE FROM product_dietary AS dietary
USING product
WHERE dietary.product_id = product.id AND product.category = 'duty_free';

ALTER TABLE product ADD CONSTRAINT product_premium_meal_only_check
  CHECK (category = 'meal' OR NOT is_premium);
