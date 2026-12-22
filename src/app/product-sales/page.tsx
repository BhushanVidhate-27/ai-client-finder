import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/context";
import { listSalesDrafts } from "@/lib/data/product-sales";
import { listSalesOffers } from "@/lib/data/sales-offers";
import { readSalesPipeline } from "@/lib/data/sales-pipeline";
import ProductSalesClient from "./sales-client";

export const dynamic = "force-dynamic";

export default async function ProductSalesPage() {
  if (!await getSession()) redirect("/login?next=/product-sales");
  return <ProductSalesClient initialDrafts={listSalesDrafts()} initialOffers={listSalesOffers()}
    initialPipeline={readSalesPipeline()} />;
}
