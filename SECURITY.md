# Security policy

Please do not report security problems in public issues.

Report them through GitHub's private vulnerability reporting: open the **Security** tab of this repository and choose **Report a vulnerability**. Include what an attacker needs (network access to which port, a token or not), the steps to reproduce, and the impact you expect.

Only the latest version on the default branch is supported. The threat model is described in the README under "Security"; in short, the web UI on port 3000 is assumed to sit behind an authenticating proxy, while the MCP endpoint on port 3001 is assumed to be reachable from the internet.
