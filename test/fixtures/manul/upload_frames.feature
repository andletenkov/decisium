@url:http://127.0.0.1:4791/upload.html
Feature: Upload into a field inside an iframe

  Scenario: A same-origin frame, then a cross-site one
    When I upload "files/notes.txt" as the attachment
    Then I should see "Attachment got notes.txt (17 bytes)"
    And I should not see "Evidence got"
    When I upload "files/notes.txt" as the evidence
    Then I should see "Evidence got notes.txt (17 bytes)"
