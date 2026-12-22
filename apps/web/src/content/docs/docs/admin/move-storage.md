---
title: Move your files to other storage
description: Move stored files between a bucket and a volume on the server without losing any.
quadrant: how-to
reader: administrator
next:
  link: /docs/admin/server-health/
  label: Check server health
---

Needs server access.

Artiflow keeps file contents either in an S3-compatible bucket or in a folder on the server. The database does not record which one, so moving means copying the files and changing a setting.

```text title="Prompt for your agent"
Help me move the stored files of my Artiflow in /opt/artiflow from <current-storage> to <new-storage>. First inspect only and do not print secrets. Show me the plan, including how to go back. Ask before stopping the API, changing .env.prod or copying. Compare file counts and sizes before switching. Do not delete the old copy.
```

:::caution
[Back up](/docs/admin/backup-restore/) first. A file missed by the copy stays unnoticed until someone opens the artifact it belongs to.
:::

The API is offline during the move.

1. Stop it, so nothing new is written:

   ```sh
   docker compose --env-file .env.prod -f docker-compose.prod.yml stop api
   ```

2. Copy the `artifacts/` and `assets/` folders to the new place, keeping every file name. `staging/` holds unfinished uploads and can be left out. With `rclone`, use the line that matches your direction:

   ```sh
   rclone copy s3remote:artiflow-bucket /var/lib/artiflow/storage
   rclone copy /var/lib/artiflow/storage s3remote:artiflow-bucket
   ```

3. Compare the number and size of files on both sides, for example with `rclone size`.
4. In `.env.prod`, set `ARTIFLOW_STORAGE_DRIVER`. For `local`, also set `ARTIFLOW_STORAGE_LOCAL_ROOT` to an absolute path on the mounted volume. For a bucket, set the `ARTIFLOW_S3_*` values, listed in [Server settings](/docs/admin/settings/).
5. Start the API so it reads the new settings:

   ```sh
   docker compose --env-file .env.prod -f docker-compose.prod.yml up -d
   ```

6. Check `/api/health`, then open an old artifact and a recent one.

To go back, restore the old settings and run the same start command. Files created after the switch exist only in the new place, so copy them back first. Delete the old copy only when you are sure you no longer need it.
