---
type: security
area: api
---

A request with a very long list is refused on its length, before any item
is read. A caller with a valid key could send a 1 MB list of junk items
that cost the API about 170 ms and 170 MB to turn down, on three fields.
`docs/image-scan.md` says what the image scan still reports and why.
