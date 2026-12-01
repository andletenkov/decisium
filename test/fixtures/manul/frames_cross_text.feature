@url:http://127.0.0.1:4791/frames.html
Feature: A cross-origin frame's text is read

  Scenario: Text
    Then I should see "Host page"
    And I should see "Cross origin text"
