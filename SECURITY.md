# Security

## What counts

Ceteris opens files from your device and promises that your data never leaves it. Please report, privately, anything that breaks that:

- any way dataset rows or results could be sent off the device;
- a data file (CSV, Excel, Stata `.dta`) or a project file (`.ctrs`) that makes the app run code, read or write files it shouldn't, or crash in a way that could be exploited;
- a weakness in how the app checks for or installs updates;
- a secret, such as an API key, appearing in a log, an export or a project file.

A wrong statistic is not a security problem. Report it as an ordinary issue.

## How to report

Use **Report a vulnerability** under this repository's [Security tab](https://github.com/owenbonc/ceteris/security). That opens a private report only the maintainers can read. If you can't use it, open an ordinary issue that says only that you have a security report, with no details, and a maintainer will arrange a private channel.

Please don't publish details until a fix is released.

## Which versions get fixes

The latest release. There is no release yet, so until there is one, fixes land on `main`.
