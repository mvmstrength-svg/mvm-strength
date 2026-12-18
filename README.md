# MVM Admission Enquiry & School Strength Management

Web application for managing **Admission Enquiries** and **School Strength Reports** with role-based **Admin** and **Staff** logins.

## Features
- **Admin Login** (`admin` / `admin123`): Full access to Dashboard, Admission Enquiry (create, edit, delete, print, CSV export), School Strength (auto-promotion calculation, auto-sync with admitted enquiries, inline editing, print, CSV export), and User Management.
- **Staff Login** (`staff` / `staff123`): Focused Admission Enquiry workspace (create, edit, follow-up tracker, print). All entries sync live to Admin.
- **Mobile Responsive**: Optimized for both desktop and mobile screens.

## Run Locally
```bash
npm start
```
Then open `http://localhost:3480`.
