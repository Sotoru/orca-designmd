---
name: Heritage
description: Architectural minimalism meets journalistic gravitas.
colors:
  primary: "#1A1C1E"
  on-primary: "#FFFFFF"
  secondary: "#6C7278"
  tertiary: "#B8422E"
  on-tertiary: "#FFFFFF"
  tertiary-container: "#F4D9D2"
  neutral: "#F7F5F2"
  outline: "#D6D2CC"
  scrim: "#1A1C1E80"
typography:
  display:
    fontFamily: Georgia
    fontSize: 2.5rem
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: -0.02em
  h1:
    fontFamily: Georgia
    fontSize: 1.75rem
    fontWeight: 600
  body-md:
    fontFamily: Helvetica Neue
    fontSize: 1rem
    lineHeight: 1.5
  label-caps:
    fontFamily: Menlo
    fontSize: 0.75rem
    fontWeight: 500
    letterSpacing: 0.08em
rounded:
  none: 0px
  sm: 4px
  md: 8px
  lg: 16px
  full: 999px
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 48px
motion:
  fast:
    duration: 100ms
    timingFunction: ease-out
  standard:
    duration: 250ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
components:
  button-primary:
    backgroundColor: "{colors.tertiary}"
    textColor: "{colors.on-tertiary}"
    rounded: "{rounded.sm}"
    padding: 12px
    typography: "{typography.label-caps}"
  button-secondary:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.secondary}"
    rounded: "{rounded.sm}"
    padding: 12px
  card:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.primary}"
    rounded: "{rounded.lg}"
    padding: 24px
  chip:
    backgroundColor: "{colors.tertiary-container}"
    textColor: "{colors.tertiary}"
    rounded: "{rounded.full}"
    padding: 8px
---

## Overview

Ink and limestone.

## Colors

Rooted in neutrals with one accent.
