# Waste & damage

One record for every misprinted, damaged or unusable piece: when it happened, the machine, the decoration and its sub type, how many pieces, why, and what it cost.

## Reporting

**Report damage** is on the job page, on the job's work sheet and in Floor Mode. It fills in what the job already says, and every field can still be changed:

| Field | Filled in from | When the job has none |
| --- | --- | --- |
| Machine | The machine runs on the job's cost sheet (**All tools → Machine & job costs**) | No machine |
| Decoration and sub type | The job's decoration | No decoration, No sub type |
| Product | The job's product, or the garment typed on it | No product |

When a job has more than one machine, product, decoration or sub type, the form asks which one instead of guessing.

The person types the quantity and chooses the reason, and can add a note and a photo. The quantity is text and is kept as typed, so `5`, `5 pcs` and `5 (2 XL, 3 L)` all work. It must start with the number of single pieces, because the amount lost and the stock are worked out from that number. `2 dozen`, `5-6` and `24x36` are refused. Photos are made smaller before they are sent, which also removes the location a phone saves in them.

A staff report always starts as **Pending** and is saved under the person who sent it. Staff see their own reports on a job. They never see a cost, a total or the Waste & Damage screen. The job's **History** does list every damage report on that job, without the name of the person or any money.

A manager can also add damage from **All tools → Waste & damage → Add damage**, with or without a job. A manager's own entry is approved as it is saved.

## Approving

Open a pending report with **Check**. The amount lost is the quantity times the cost of one piece, never the selling price:

| Cost of one piece | Filled in from |
| --- | --- |
| Blank product | The product cost in the catalog |
| Ink / film | The consumables cost saved on the job, or else the last approved entry with the same decoration and sub type |
| Machine | The machine's hourly cost ÷ its pieces an hour (Costing) |
| Labor | The staff member's hourly cost ÷ the machine's pieces an hour (Costing) |

A cost the shop has not set up is left empty and says so. Any figure can be typed over.

- **Approve** counts the loss and, when ticked, takes the pieces out of stock. Garments the customer supplied are not ticked, because they were never the shop's stock.
- **Reject** keeps the report in the list without counting it.
- **Void** removes an approved entry from the totals and puts back the stock it took.

Changing the quantity of an approved entry moves only the difference in stock. Rejecting and voiding ask for a reason, and every change stays in the entry's history. Deleting a job keeps its damage entries and their job number.

## Reading the totals

Only approved entries count, on the date the damage happened. The date range applies to the tiles and the breakdowns; the search and filters apply only to the list below them. **Download CSV** exports the filtered list. Its Quantity column is the text that was typed, and Pieces is the number counted.

Damage entries do not change a job's profitability figure.
