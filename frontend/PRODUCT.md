# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
- Sub-admins, one per location: add products and keep the stock of their own location right.
- Super admins and the project team: see every location, assign people to locations, manage users and reason codes.
- Staff accounts also exist (record stock at their location). People who sign up themselves start with no location and can't use the inventory until a super admin assigns one.

## Product Purpose
Inventory system for a super admin's multiple locations or branches (any kind: the demo data happens to use school labs and a cafeteria). Built for an Advanced Database Systems course (defense 2026-12-07). It tracks products per location, stock movements and their audit trail.

Copy must stay location-agnostic: never name a specific kind of location (labs, cafeteria, warehouse) as what the system is for.

## Operating Context
Used in a browser on laptops and phones. Shown to a panel at the course defense.

## Capabilities and Constraints
- Stock moves only as IN (stock arriving into a location), OUT (leaving a location) and TRANSFER/XFER (between locations); adjustments correct counts.
- SKUs are per location: the location's prefix plus a running number (e.g. `L1-01-015`).
- Roles: `super_admin`, `sub_admin`, `staff`. No location means no inventory access.
- Visual changes must not change behaviour, API calls, routes, role checks or data.

## Brand Commitments
Name "Invex", logo at `/assets/logo.png`. App language is English.

## Evidence on Hand
Real data lives only in the team's database; sign-in pages show no data and must not invent figures.
