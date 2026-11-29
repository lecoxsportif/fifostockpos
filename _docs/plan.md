<!-- TODO(owner): confirm whether "Build a mobile app:" belongs in the spec -->

Build a mobile app:

# Product Specification: Dual-Source Inventory & POS System

Objective: Build a secure, fraud-resistant Inventory and POS system optimized for two supply chains: informal market purchasing (e.g., Makola - photo/manual input) and formal retail sourcing (e.g., Melchior - barcode scanning). The system must automatically manage price transitions using FIFO (First-In, First-Out) cost tracking.

## System Architecture & Tech Stack (Recommended)

Mobile App (POS & Buyer Intake): Flutter or React Native (Cross-platform iOS/Android, optimized for offline-first resilience due to fluctuating network stability). Backend & Database: Supabase or Firebase (Real-time data synchronization, secure cloud storage for photo verification). Admin Web Dashboard: React or Vue.js (For owner/manager financial reporting and approvals).

## User Roles & Permissions (Fraud Prevention)

To eliminate internal fraud, enforce strict Role-Based Access Control (RBAC): Administrator (Owner): Full CRUD (Create, Read, Update, Delete) permissions. Can view cost/sales reports, approve new purchasing batches, and manually adjust inventory. Buyer (Sourcing Team): Can only log new purchases via the Intake Module (Market or Retail modes). Cannot view overall company profits or edit existing prices. Cashier (Sales Team): Can only ring up sales on the POS interface and log end-of-shift cash counts. Cannot edit product costs, view purchase history, or delete transaction logs.

## Core Modules & Step-by-Step Logic

### Module A: The Dual-Source Purchasing Intake (For Buyers)

When a buyer restocks inventory, they must choose one of two workflows inside the app:

```text
[Select Sourcing Mode]
                   /          \
     [Option 1: Melchior]     [Option 2: Makola]
            |                         |
     Scan Barcode             Take Live Photo
            |                         |
     Fetch Existing Item      Select Item from Dropdown
            \                         /
     Input: Quantity + Cost (Melchior: Unit Cost Price; Makola: Total Amount Paid)
                      |
         Sent to Admin for Approval
```

#### Melchior Mode (Barcode Sourcing)

Buyer selects Melchior Mode. App opens the device camera to scan the product's barcode. System searches the database. If the item exists, it auto-populates the item name. (If new, the buyer creates a basic profile). Buyer inputs: Quantity Purchased and Unit Cost Price. Buyer submits. The data is held in a Pending Approval state.

#### Makola Mode (Informal Market Sourcing)

Buyer selects Makola Mode. Mandatory Action: App opens a dedicated, live-only camera interface. Gallery uploads are strictly disabled to prevent reusing old photos. The buyer must take a clear photo of the physical items purchased. Buyer selects the item from a searchable dropdown menu (e.g., "Tomato Paste 400g"). Buyer inputs: Quantity Purchased and Total Amount Paid (system calculates Unit Cost). Buyer submits. The data and the image link are held in a Pending Approval state.

### Module B: Admin Review & FIFO Queue Logic (For Administrators)

To prevent immediate, unauthorized price jumps while old stock is still on shelves, the backend must use FIFO Batch Tracking. When a Buyer submits an entry, it appears on the Admin Dashboard. The Administrator reviews the photo (for Makola) or the barcode details (for Melchior), and sets/approves the corresponding Retail Selling Price. Upon the Administrator's approval, the system creates a discrete Inventory Batch in the database:

<!-- prettier-ignore -->
```json
{
  "batch_id": "BATCH-2026-001",
  "item_id": "RICE-50KG",
  "cost_price": 400.00,
  "selling_price": 500.00,
  "qty_purchased": 10,
  "qty_remaining": 10,
  "status": "queued"
}
```

Batch status is one of three values. queued: approved, waiting behind the active batch. active: the batch the POS sells from; there is at most one per item, and a new batch is active only if the item has no other active or queued batch. depleted: qty_remaining is 0 (if stock is returned by a refund or adjustment, the batch goes back to queued).

The FIFO Rule for the POS: The POS sells from the active batch, which is the oldest approved batch where qty_remaining > 0. The moment the active batch's qty_remaining hits 0, the system automatically changes its status to depleted, promotes the next queued batch (oldest approval first) to active, and pushes the new selling_price to the POS screen in real-time.

### Module C: The Fraud-Proof POS Interface (For Cashiers)

Cashier selects items on a simplified grid interface or scans a barcode. The POS automatically displays the price associated with the currently active FIFO batch. When the transaction is completed, the system deducts the quantity directly from that active batch. Immutable Ledger: Once a sale is pressed, it is final. Cashiers cannot delete line items or edit transaction values. If an error occurs, they must press an "Issue Refund/Void" button, which logs a flagged entry to the Admin Dashboard for the Administrator's post-reconciliation review. End-of-Shift Reconciliation: Before logging out, the cashier must perform a blind cash count. They type in the exact physical cash in the drawer (e.g., "1,200 GHS"). The system calculates the variance against digital sales logs and reports any discrepancies directly to the Administrator. The POS keeps ringing up sales while offline and syncs them when the connection returns.

### Module D: Admin Analytics & Reports

Provide a secure dashboard containing: Real-time Stock Alerts: Flagging items when total aggregate stock across all batches falls below a customizable "Reorder Threshold". Automated Shopping List: A view compiling all low-stock items, showing exactly how many units are needed to replenish inventory to optimal levels. <!-- TODO(owner): split here? -->
Financial Reports: Cost of Goods Sold (COGS): Calculated accurately using the exact cost of the specific batch sold, rather than an inaccurate global average. Gross Profit Margins: Real-time visibility into daily, weekly, and monthly net metrics.
