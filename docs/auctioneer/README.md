# Auctioneer Forever reference

This is an offline comparison for the December 21 Alliance scan. The Python script is a portable copy of the original full-scan parser. It takes an explicit input file, leaves the seller column blank and omits the source path from its metadata. The production importer lives in `packages/auctions/src/export`.

## Reproduce the numbers

Run from the repository root with Python 3.10 or newer. The archive contains one file. Extract it locally before parsing. The web importer accepts Lua or gzip.

```sh
python -m zipfile -e docs/auctioneer/forever-alliance-2026-12-21.zip exports/auctioneer
python docs/auctioneer/auctioneer.py --file exports/auctioneer/Auc-ScanData.lua
python docs/auctioneer/auctioneer.py --quote 2453 410
```

The scripts use only the Python standard library. Generated files stay under the ignored `exports/auctioneer/` directory. Keep future uploads and parsed rows out of Git. This reviewed snapshot has no seller values. Other scans can contain personal information.

| Measure | Expected |
| --- | ---: |
| Full scan finished in UTC | 2026-12-22 02:23:41 |
| LastFullScan, Unix seconds | 1797906221 |
| Packed strings | 54 |
| Listing rows | 300,665 |
| Rows with a buyout | 300,650 |
| Bid-only rows | 15 |
| Item IDs with buyouts | 7,476 |
| Total units with a buyout | 3,276,482 |

The server key `_Alliance` supplies only the faction. Use the embedded timestamp. The client rewrites the save on logout. Item ID, stack count, total buyout and flags are fields 23, 11, 17 and 21 respectively, counting from 1. Flag 4 marks 48,168 rows filtered by Auctioneer for statistics. Those rows are still present in this scan.

The Python summary groups by item ID. The TypeScript importer retains suffixes and reports 29,976 variants and 84,579 price levels. Compare like groups. The quote command is for stackable commodities. For 410 Bruiseweed it consumes 6 at 27 copper, 67 at 28 and 337 at 30, for 12,148 copper. All prices are asks.

## SHA-256

- ZIP `c5cb0d88b4f79f38af8b4ff3172717213db778ffee340eefa6fc47df586e6502`
- Extracted Lua `f060a276fab889f107596367e855956280221351ffacac18e198081ef991e315`
