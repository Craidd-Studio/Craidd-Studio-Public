# The package lists the files in this folder but does not own the folder, so rpm leaves it behind.
# After an upgrade it is not empty, and stays.
rmdir /usr/share/licenses/craidd-studio 2>/dev/null || :
