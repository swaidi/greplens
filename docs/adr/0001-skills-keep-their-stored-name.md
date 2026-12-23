# Skills keep the stored name "categories"

Skills were called categories before 0.3.0, and every database and package made since 0.1.0 uses that name. The code and
the interface say *skills*; `db.py` translates at the point where data is saved and read. Renaming the stored data would
stop older versions from opening newer packages, for no gain that a user would see.
