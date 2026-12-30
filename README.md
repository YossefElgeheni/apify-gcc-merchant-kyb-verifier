# GCC Merchant KYB Verifier & Trust Score (MCP)

**Dual-mode Batch + Multi-Tenant MCP Server Actor** for verifying **Saudi & GCC e-commerce stores** live: **Saudi Business Center (SBC)** certificate, **CR / Unified 700**, **ZATCA VAT**, **UAE TRN**, platform (`Salla`, `Zid`, `Shopify`, `WooCommerce`, `EasyOrders`, `Magento`), **BNPL gateways** (`Tabby`, `Tamara`, `Mada`, `STC Pay`, `Apple Pay`, `Paymob`, `Fawry`, `COD`), TLS SSL, and DNS MX → deterministic **`kyb_trust_score` (0–100)** + **`evidence[]`**.

## Transparent Pay-Per-Event Pricing
| Mode / Volume | Event | Price | Total |
| :--- | :--- | :--- | :--- |
| Free Trial | `merchant-kyb-verified` | First **25 stores** | **$0.00** |
| 1,000 Stores | `merchant-kyb-verified` | `$0.015` | **$15.00** |
| Live MCP Check | `live-kyb-check` | `$0.020` | **$0.020 / call** |
| Errors / Blocked | — | `$0.000` | **$0.00** |

*Volume discounts: **Bronze (`-10%`)**, **Silver (`-20%`)**, **Gold (`-30%`)**.*

## MCP Config (`mcp.json`)
```json
{
  "mcpServers": {
    "gcc-merchant-kyb": {
      "url": "https://elgeheni--gcc-merchant-kyb-verifier.apify.actor/mcp",
      "headers": { "Authorization": "Bearer YOUR_APIFY_TOKEN" }
    }
  }
}
```
