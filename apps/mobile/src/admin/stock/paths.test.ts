import { depletedBatchesPath, itemPath, liveBatchesPath } from "./paths";

const ID = "5eed1000-0000-4000-8000-000000000001";
const SELECT =
  "select=id,cost_price,selling_price,quantity_purchased,quantity_remaining,status,approved_at,stock_adjustments(id,quantity_change,category,reason,adjusted_by,created_at)";

describe("request paths", () => {
  it("item", () => {
    expect(itemPath(ID)).toBe(`items?select=id,name,unit,active&id=eq.${ID}`);
  });

  it("live batches", () => {
    expect(liveBatchesPath(ID)).toBe(
      `inventory_batches?${SELECT}&item_id=eq.${ID}&status=neq.depleted&order=approved_at.asc.nullslast,id.asc&stock_adjustments.order=created_at.desc,id.desc&limit=200`,
    );
  });

  it("depleted batches, first page and a later offset", () => {
    expect(depletedBatchesPath(ID, 0)).toBe(
      `inventory_batches?${SELECT}&item_id=eq.${ID}&status=eq.depleted&order=approved_at.desc,id.desc&stock_adjustments.order=created_at.desc,id.desc&limit=20&offset=0`,
    );
    expect(depletedBatchesPath(ID, 40)).toContain("&limit=20&offset=40");
  });
});
